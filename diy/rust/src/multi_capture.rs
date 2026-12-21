//! Hot-switchable audio capture multiplexer (`HotSwitchCapture`).
//!
//! Keeps a single continuous `CaptureReceiver` feeding AirSend's RTP/ALAC pump while
//! allowing the user to switch between `SystemAll`, `SelectedApps` (1..N apps mixed),
//! and `ExcludeApps` on the fly with ZERO AirPlay session disconnect.

use crate::settings::{DiyRoutingConfig, LocalOutput, RoutingMode};
use audio_capture::{
    capture_channel, start_loopback_with_device, Capture, CaptureError, CaptureFormat,
    CapturePolicy, CaptureReceiver, CaptureSender,
};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};
use std::thread::{self, JoinHandle};
use std::time::Duration;

static ROUTING_EPOCH: AtomicU64 = AtomicU64::new(1);
static ACTIVE_CONFIG: OnceLock<Mutex<DiyRoutingConfig>> = OnceLock::new();

pub fn notify_routing_changed(new_cfg: DiyRoutingConfig) {
    let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(DiyRoutingConfig::default()));
    if let Ok(mut guard) = slot.lock() {
        *guard = new_cfg;
    }
    ROUTING_EPOCH.fetch_add(1, Ordering::SeqCst);
}

pub fn current_live_config(default_dir: &std::path::Path) -> DiyRoutingConfig {
    let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(crate::settings::load_config(default_dir)));
    slot.lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| crate::settings::load_config(default_dir))
}

pub struct HotSwitchCapture {
    running: Arc<AtomicBool>,
    waiting: Arc<AtomicBool>,
    mute_journal: Arc<Mutex<Option<PathBuf>>>,
    supervisor: Option<JoinHandle<()>>,
}

impl Capture for HotSwitchCapture {
    fn name(&self) -> &str {
        "AirSend-DIY HotSwitch WASAPI"
    }

    fn stop(mut self: Box<Self>) {
        self.shutdown();
    }

    fn request_local_mute(&self, journal: PathBuf) -> Result<(), CaptureError> {
        if let Ok(mut slot) = self.mute_journal.lock() {
            *slot = Some(journal);
        }
        Ok(())
    }

    fn mute_status(&self) -> &'static str {
        "off"
    }

    fn source_waiting(&self) -> bool {
        self.waiting.load(Ordering::Relaxed)
    }
}

impl HotSwitchCapture {
    fn shutdown(&mut self) {
        self.running.store(false, Ordering::SeqCst);
        if let Some(handle) = self.supervisor.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for HotSwitchCapture {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn start_hot_switch_capture(
    fmt: CaptureFormat,
    policy: CapturePolicy,
    fallback_device_id: Option<String>,
    data_dir: PathBuf,
) -> Result<(Box<dyn Capture>, CaptureReceiver), CaptureError> {
    let initial = crate::settings::load_config(&data_dir);
    {
        let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(initial.clone()));
        if let Ok(mut guard) = slot.lock() {
            *guard = initial;
        }
    }
    let (out_tx, out_rx) = capture_channel(policy);
    let running = Arc::new(AtomicBool::new(true));
    let waiting = Arc::new(AtomicBool::new(false));
    let mute_journal = Arc::new(Mutex::new(None));

    let sup_running = running.clone();
    let sup_waiting = waiting.clone();
    let sup_mute = mute_journal.clone();

    let supervisor = thread::Builder::new()
        .name("diy-hotswitch-capture".into())
        .spawn(move || {
            supervisor_loop(
                fmt,
                policy,
                fallback_device_id,
                data_dir,
                out_tx,
                sup_running,
                sup_waiting,
                sup_mute,
            );
        })
        .map_err(|e| CaptureError::Backend(format!("spawn hot-switch supervisor: {e}")))?;

    Ok((
        Box::new(HotSwitchCapture {
            running,
            waiting,
            mute_journal,
            supervisor: Some(supervisor),
        }),
        out_rx,
    ))
}

fn supervisor_loop(
    fmt: CaptureFormat,
    policy: CapturePolicy,
    fallback_device_id: Option<String>,
    data_dir: PathBuf,
    out_tx: CaptureSender,
    running: Arc<AtomicBool>,
    waiting: Arc<AtomicBool>,
    mute_journal: Arc<Mutex<Option<PathBuf>>>,
) {
    while running.load(Ordering::SeqCst) {
        let observed_epoch = ROUTING_EPOCH.load(Ordering::SeqCst);
        let cfg = current_live_config(&data_dir);
        let worker_stop = Arc::new(AtomicBool::new(true));

        let sub_flag = worker_stop.clone();
        let tx_clone = out_tx.clone();
        let wait_clone = waiting.clone();
        let dev_id = cfg.system_device_id.clone().or_else(|| fallback_device_id.clone());
        let mute_path = mute_journal.lock().ok().and_then(|g| g.clone());
        let leg_dir = data_dir.clone();

        let worker = thread::Builder::new()
            .name("diy-capture-leg".into())
            .spawn(move || {
                run_single_leg(fmt, policy, cfg, dev_id, mute_path, leg_dir, tx_clone, &sub_flag, &wait_clone);
            })
            .ok();

        while running.load(Ordering::SeqCst)
            && ROUTING_EPOCH.load(Ordering::SeqCst) == observed_epoch
        {
            if worker.as_ref().is_some_and(|w| w.is_finished()) {
                break;
            }
            thread::sleep(Duration::from_millis(30));
        }

        worker_stop.store(false, Ordering::SeqCst);
        if let Some(w) = worker {
            let _ = w.join();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_single_leg(
    fmt: CaptureFormat,
    policy: CapturePolicy,
    cfg: DiyRoutingConfig,
    device_id: Option<String>,
    mute_path: Option<PathBuf>,
    data_dir: PathBuf,
    out_tx: CaptureSender,
    leg_running: &AtomicBool,
    waiting: &AtomicBool,
) {
    #[cfg(windows)]
    {
        let journal = crate::session_mute::journal_path(&data_dir);
        crate::session_mute::restore_from_journal(&journal);
        let sync = cfg.local_output == LocalOutput::Sync;
        if cfg.mode != RoutingMode::SystemAll || sync {
            // PC speakers replay the captured audio delayed so they sound together with the soundbar.
            let _local = sync.then(|| {
                crate::local_sync::start(fmt, cfg.sync_delay_ms, device_id.clone())
            });
            let plan = crate::win_loopback::FilterPlan {
                mode: cfg.mode,
                selected: cfg.selected_apps,
                excluded: cfg.excluded_apps,
                exclude_self: sync,
                // 同步模式需要保留电脑本地声音作为音源，不能把被捕获的应用静音。
                // 只有“只回音壁”模式才静音源应用，避免电脑和回音壁重复出声。
                mute_sessions: !sync,
                mute_journal: journal,
            };
            crate::win_loopback::run_filtered_loopback(fmt, plan, out_tx, leg_running, waiting);
            return;
        }
    }
    #[cfg(not(windows))]
    let _ = data_dir;

    let _ = cfg;
    waiting.store(false, Ordering::Relaxed);
    match start_loopback_with_device(fmt, policy, device_id) {
        Ok((inner, inner_rx)) => {
            if let Some(journal) = mute_path {
                let _ = inner.request_local_mute(journal);
            }
            while leg_running.load(Ordering::Relaxed) {
                match inner_rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(frame) => {
                        if matches!(
                            out_tx.try_send(frame),
                            Err(crossbeam_channel::TrySendError::Disconnected(_))
                        ) {
                            break;
                        }
                    }
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
                    Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                }
            }
            inner.stop();
        }
        Err(err) => {
            tracing::warn!(%err, "system loopback leg failed; retrying shortly");
            thread::sleep(Duration::from_millis(250));
        }
    }
}
