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
static STREAMING_ACTIVE: AtomicBool = AtomicBool::new(false);
static ACTIVE_CONFIG: OnceLock<Mutex<DiyRoutingConfig>> = OnceLock::new();
static ACTIVE_FALLBACK_DEV: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn needs_leg_restart(old: &DiyRoutingConfig, next: &DiyRoutingConfig) -> bool {
    old.mode != next.mode
        || old.selected_apps != next.selected_apps
        || old.excluded_apps != next.excluded_apps
        || old.ultra_low_local_buffer != next.ultra_low_local_buffer
        || old.system_device_id != next.system_device_id
}

#[cfg(windows)]
fn apply_live_pc_output(cfg: &DiyRoutingConfig, data_dir: &std::path::Path) {
    let fallback = ACTIVE_FALLBACK_DEV
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone());
    let dev_id = cfg.system_device_id.as_deref().or(fallback.as_deref());
    let should_mute_pc = cfg.local_output == LocalOutput::SoundbarOnly;
    if let Err(err) = crate::pc_audio::set_mute(dev_id, should_mute_pc, data_dir) {
        tracing::warn!(%err, should_mute_pc, "failed to toggle PC hardware mute");
    }
    if !should_mute_pc {
        crate::pc_audio::unmute_all_app_sessions();
    }
}

pub fn notify_routing_changed(new_cfg: DiyRoutingConfig) {
    crate::dsp_eq::update_live_eq(new_cfg.software_eq.clone());
    let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(DiyRoutingConfig::default()));
    let restart = if let Ok(mut guard) = slot.lock() {
        let changed = needs_leg_restart(&guard, &new_cfg);
        *guard = new_cfg.clone();
        changed
    } else {
        true
    };
    if restart {
        ROUTING_EPOCH.fetch_add(1, Ordering::SeqCst);
    }
    #[cfg(windows)]
    if STREAMING_ACTIVE.load(Ordering::SeqCst) {
        apply_live_pc_output(&new_cfg, &crate::guard::data_dir());
    }
}

pub fn current_live_config(default_dir: &std::path::Path) -> DiyRoutingConfig {
    let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(crate::settings::load_config(default_dir)));
    slot.lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| crate::settings::load_config(default_dir))
}

pub fn is_streaming_active() -> bool {
    STREAMING_ACTIVE.load(Ordering::SeqCst)
}

pub struct HotSwitchCapture {
    running: Arc<AtomicBool>,
    waiting: Arc<AtomicBool>,
    data_dir: PathBuf,
    supervisor: Option<JoinHandle<()>>,
}

impl Capture for HotSwitchCapture {
    fn name(&self) -> &str {
        "AirSend-DIY HotSwitch WASAPI"
    }

    fn stop(mut self: Box<Self>) {
        self.shutdown();
    }

    fn request_local_mute(&self, _journal: PathBuf) -> Result<(), CaptureError> {
        Ok(())
    }

    fn mute_status(&self) -> &'static str {
        "managed_by_diy"
    }

    fn source_waiting(&self) -> bool {
        self.waiting.load(Ordering::Relaxed)
    }
}

impl HotSwitchCapture {
    fn shutdown(&mut self) {
        let was_running = self.running.swap(false, Ordering::SeqCst);
        STREAMING_ACTIVE.store(false, Ordering::SeqCst);
        if let Some(handle) = self.supervisor.take() {
            let _ = handle.join();
        }
        #[cfg(windows)]
        if was_running {
            crate::pc_audio::release_stream_mute(&self.data_dir);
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
    crate::dsp_eq::update_live_eq(initial.software_eq.clone());
    if let Ok(mut fb) = ACTIVE_FALLBACK_DEV
        .get_or_init(|| Mutex::new(None))
        .lock()
    {
        *fb = fallback_device_id.clone();
    }
    {
        let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(initial.clone()));
        if let Ok(mut guard) = slot.lock() {
            *guard = initial.clone();
        }
    }
    STREAMING_ACTIVE.store(true, Ordering::SeqCst);
    #[cfg(windows)]
    {
        crate::pc_audio::unmute_all_app_sessions();
        apply_live_pc_output(&initial, &data_dir);
    }

    let (out_tx, out_rx) = capture_channel(policy);
    let running = Arc::new(AtomicBool::new(true));
    let waiting = Arc::new(AtomicBool::new(false));

    let sup_running = running.clone();
    let sup_waiting = waiting.clone();
    let sup_dir = data_dir.clone();

    let supervisor = thread::Builder::new()
        .name("diy-hotswitch-capture".into())
        .spawn(move || {
            supervisor_loop(
                fmt,
                policy,
                fallback_device_id,
                sup_dir,
                out_tx,
                sup_running,
                sup_waiting,
            );
        })
        .map_err(|e| CaptureError::Backend(format!("spawn hot-switch supervisor: {e}")))?;

    Ok((
        Box::new(HotSwitchCapture {
            running,
            waiting,
            data_dir,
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
) {
    while running.load(Ordering::SeqCst) {
        let observed_epoch = ROUTING_EPOCH.load(Ordering::SeqCst);
        let cfg = current_live_config(&data_dir);
        let worker_stop = Arc::new(AtomicBool::new(true));

        let sub_flag = worker_stop.clone();
        let tx_clone = out_tx.clone();
        let wait_clone = waiting.clone();
        let dev_id = cfg
            .system_device_id
            .clone()
            .or_else(|| fallback_device_id.clone());
        let leg_dir = data_dir.clone();

        let worker = thread::Builder::new()
            .name("diy-capture-leg".into())
            .spawn(move || {
                run_single_leg(fmt, policy, cfg, dev_id, leg_dir, tx_clone, &sub_flag, &wait_clone);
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
    data_dir: PathBuf,
    out_tx: CaptureSender,
    leg_running: &AtomicBool,
    waiting: &AtomicBool,
) {
    #[cfg(windows)]
    if cfg.mode != RoutingMode::SystemAll {
        let journal = crate::session_mute::journal_path(&data_dir);
        crate::session_mute::restore_from_journal(&journal);
        let plan = crate::win_loopback::FilterPlan {
            mode: cfg.mode,
            selected: cfg.selected_apps,
            excluded: cfg.excluded_apps,
            exclude_self: false,
            mute_sessions: false,
            mute_journal: journal,
        };
        crate::win_loopback::run_filtered_loopback(fmt, plan, out_tx, leg_running, waiting);
        return;
    }
    #[cfg(not(windows))]
    let _ = (&cfg, &data_dir);

    waiting.store(false, Ordering::Relaxed);
    let mut eq = crate::dsp_eq::RealtimeEqProcessor::new(fmt.sample_rate);
    match start_loopback_with_device(fmt, policy, device_id) {
        Ok((inner, inner_rx)) => {
            while leg_running.load(Ordering::Relaxed) {
                match inner_rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(mut frame) => {
                        eq.process_in_place(&mut frame.samples, frame.channels);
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
