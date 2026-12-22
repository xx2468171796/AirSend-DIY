//! Hot-switchable audio capture multiplexer (`HotSwitchCapture`).
//!
//! Keeps a single continuous `CaptureReceiver` feeding AirSend's RTP/ALAC pump while
//! allowing the user to switch between `SystemAll`, `SelectedApps` (1..N apps mixed),
//! `ExcludeApps`, and `SoundbarOnly` <-> `Sync` (millisecond-aligned PC + Soundbar playback)
//! on the fly with ZERO AirPlay session disconnect.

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
        || old.local_output != next.local_output
        || old.preserve_native_fx != next.preserve_native_fx
        || old.selected_apps != next.selected_apps
        || old.excluded_apps != next.excluded_apps
        || old.ultra_low_local_buffer != next.ultra_low_local_buffer
        || old.system_device_id != next.system_device_id
}

pub fn notify_routing_changed(new_cfg: DiyRoutingConfig) {
    crate::dsp_eq::update_live_eq(new_cfg.software_eq.clone());
    crate::pc_dsp::update_live_pc_dsp(new_cfg.pc_eq_mode, new_cfg.pc_software_eq.clone());
    crate::speaker_channels::update_live_channels(new_cfg.speaker_channels.clone());
    crate::stream_quality::set_live_quality(new_cfg.stream_quality);
    #[cfg(windows)]
    crate::local_sync::set_delay_ms(new_cfg.sync_delay_ms);

    let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(DiyRoutingConfig::default()));
    let restart = if let Ok(mut guard) = slot.lock() {
        let changed = needs_leg_restart(&guard, &new_cfg);
        *guard = new_cfg;
        changed
    } else {
        true
    };
    if restart {
        ROUTING_EPOCH.fetch_add(1, Ordering::SeqCst);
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
        #[cfg(windows)]
        crate::auto_calibrate::set_metronome(false);
        if let Some(handle) = self.supervisor.take() {
            let _ = handle.join();
        }
        #[cfg(windows)]
        if was_running {
            crate::pc_audio::release_stream_mute(&self.data_dir);
        }
        if was_running {
            if let Ok(ip) = crate::hooks::active_soundbar_ip(None) {
                crate::soundbar_takeover::on_stream_stopped_async(self.data_dir.clone(), ip);
            }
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
    crate::dsp_eq::set_soundbar_muted(false);
    crate::dsp_eq::update_live_eq(initial.software_eq.clone());
    crate::pc_dsp::update_live_pc_dsp(initial.pc_eq_mode, initial.pc_software_eq.clone());
    crate::speaker_channels::update_live_channels(initial.speaker_channels.clone());
    crate::stream_quality::set_live_quality(initial.stream_quality);
    #[cfg(windows)]
    crate::local_sync::set_delay_ms(initial.sync_delay_ms);

    if let Ok(mut fb) = ACTIVE_FALLBACK_DEV.get_or_init(|| Mutex::new(None)).lock() {
        *fb = fallback_device_id.clone();
    }
    {
        let slot = ACTIVE_CONFIG.get_or_init(|| Mutex::new(initial.clone()));
        if let Ok(mut guard) = slot.lock() {
            *guard = initial.clone();
        }
    }
    STREAMING_ACTIVE.store(true, Ordering::SeqCst);
    if let Ok(ip) = crate::hooks::active_soundbar_ip(None) {
        crate::soundbar_control::enforce_volume_after_stream_live(
            ip,
            initial.saved_hw_volume,
            initial.allow_full_volume,
        );
        crate::soundbar_takeover::on_stream_starting_async(data_dir.clone(), ip);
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
        let dev_id = cfg.system_device_id.clone().or_else(|| fallback_device_id.clone());
        let leg_dir = data_dir.clone();

        let worker = thread::Builder::new()
            .name("diy-capture-leg".into())
            .spawn(move || {
                run_single_leg(fmt, policy, cfg, dev_id, leg_dir, tx_clone, &sub_flag, &wait_clone);
            })
            .ok();

        let mut guard_ticks = 0u32;
        while running.load(Ordering::SeqCst)
            && ROUTING_EPOCH.load(Ordering::SeqCst) == observed_epoch
        {
            if worker.as_ref().is_some_and(|w| w.is_finished()) {
                break;
            }
            thread::sleep(Duration::from_millis(30));
            guard_ticks = guard_ticks.wrapping_add(1);
            #[cfg(windows)]
            if guard_ticks % 50 == 0 {
                let live_cfg = current_live_config(&data_dir);
                if live_cfg.local_output == LocalOutput::Sync && !live_cfg.preserve_native_fx {
                    let pref = live_cfg.system_device_id.as_deref().or(fallback_device_id.as_deref());
                    if let Ok(t) = crate::pc_audio::resolve_sync_topology(pref, Some(&data_dir)) {
                        if t.has_virtual_front {
                            crate::pc_audio::set_enhancer_bridge_mute(
                                &t.physical_id,
                                t.bridge_exe.as_deref(),
                                true,
                                &data_dir,
                            );
                        }
                    }
                }
            }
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
    {
        let journal = crate::session_mute::journal_path(&data_dir);
        crate::session_mute::restore_from_journal(&journal);

        let topo = crate::pc_audio::resolve_sync_topology(device_id.as_deref(), Some(&data_dir)).ok();
        let sync = cfg.local_output == LocalOutput::Sync;
        let native_passthrough = sync && cfg.preserve_native_fx;

        let _sync_guard = if native_passthrough {
            // Keep FxSound / Windows native audio path 100% untouched & unmuted so all FxSound effects work live!
            if let Some(ref t) = topo {
                crate::pc_audio::set_enhancer_bridge_mute(
                    &t.physical_id,
                    t.bridge_exe.as_deref(),
                    false,
                    &data_dir,
                );
                let _ = crate::pc_audio::set_mute(Some(&t.physical_id), false, &data_dir);
            } else {
                let _ = crate::pc_audio::set_mute(device_id.as_deref(), false, &data_dir);
            }
            crate::pc_audio::unmute_all_app_sessions();
            None
        } else if sync {
            if let Some(ref t) = topo {
                let _ = crate::pc_audio::set_mute(Some(&t.physical_id), false, &data_dir);
                if t.has_virtual_front {
                    crate::pc_audio::set_enhancer_bridge_mute(
                        &t.physical_id,
                        t.bridge_exe.as_deref(),
                        true,
                        &data_dir,
                    );
                }
            } else {
                let _ = crate::pc_audio::set_mute(device_id.as_deref(), false, &data_dir);
            }
            crate::pc_audio::unmute_all_app_sessions();
            let render_id = topo.as_ref().map(|t| t.physical_id.clone()).or_else(|| device_id.clone());
            Some(crate::local_sync::start(fmt, cfg.sync_delay_ms, render_id))
        } else {
            if let Some(ref t) = topo {
                crate::pc_audio::set_enhancer_bridge_mute(
                    &t.physical_id,
                    t.bridge_exe.as_deref(),
                    false,
                    &data_dir,
                );
                let _ = crate::pc_audio::set_mute(Some(&t.physical_id), true, &data_dir);
            } else {
                let _ = crate::pc_audio::set_mute(device_id.as_deref(), true, &data_dir);
            }
            crate::pc_audio::unmute_all_app_sessions();
            None
        };

        // When `preserve_native_fx` is enabled in `SystemAll` mode and an enhancer bridge (e.g. `fxsound.exe`)
        // is active, capture post-FxSound audio directly from the enhancer process so Soundbar ALSO gets FxSound DSP!
        if native_passthrough && cfg.mode == RoutingMode::SystemAll {
            if let Some(bridge_exe) = topo.as_ref().and_then(|t| t.bridge_exe.clone()) {
                let plan = crate::win_loopback::FilterPlan {
                    mode: RoutingMode::SelectedApps,
                    selected: vec![crate::settings::AppTarget::from_exe_or_path(&bridge_exe, None)],
                    excluded: Vec::new(),
                    exclude_self: true,
                    mute_sessions: false,
                    mute_journal: journal,
                };
                crate::win_loopback::run_filtered_loopback(fmt, plan, out_tx, leg_running, waiting);
                return;
            }
        }

        let has_virtual_front = topo.as_ref().is_some_and(|t| t.has_virtual_front);
        let using_local_sync = sync && !native_passthrough;
        if cfg.mode != RoutingMode::SystemAll || (using_local_sync && !has_virtual_front) {
            let plan = crate::win_loopback::FilterPlan {
                mode: cfg.mode,
                selected: cfg.selected_apps,
                excluded: cfg.excluded_apps,
                exclude_self: using_local_sync && !has_virtual_front,
                mute_sessions: false,
                mute_journal: journal,
            };
            crate::win_loopback::run_filtered_loopback(fmt, plan, out_tx, leg_running, waiting);
            return;
        }

        let sys_cap_id = topo
            .and_then(|t| t.system_capture_id)
            .or(device_id);
        run_system_loopback_leg(fmt, policy, sys_cap_id, out_tx, leg_running, waiting);
    }

    #[cfg(not(windows))]
    {
        let _ = (&cfg, &data_dir);
        run_system_loopback_leg(fmt, policy, device_id, out_tx, leg_running, waiting);
    }
}

fn run_system_loopback_leg(
    fmt: CaptureFormat,
    policy: CapturePolicy,
    capture_device_id: Option<String>,
    out_tx: CaptureSender,
    leg_running: &AtomicBool,
    waiting: &AtomicBool,
) {
    waiting.store(false, Ordering::Relaxed);
    let mut eq = crate::dsp_eq::RealtimeEqProcessor::new(fmt.sample_rate);
    let mut pc_eq = crate::pc_dsp::PcDacProcessor::new(fmt.sample_rate);
    let mut ch_proc = crate::speaker_channels::SpeakerChannelProcessor::new(fmt.sample_rate);
    let mut q_shaper = crate::stream_quality::StreamQualityShaper::new(fmt.sample_rate);
    match start_loopback_with_device(fmt, policy, capture_device_id) {
        Ok((inner, inner_rx)) => {
            while leg_running.load(Ordering::Relaxed) {
                match inner_rx.recv_timeout(Duration::from_millis(40)) {
                    Ok(mut frame) => {
                        #[cfg(windows)]
                        {
                            let (mut sb_pcm, mut pc_pcm) = crate::auto_calibrate::route_chunk(frame.samples);
                            eq.process_in_place(&mut sb_pcm, frame.channels);
                            pc_eq.process_pc_pcm(&mut pc_pcm, frame.channels);
                            crate::local_sync::feed(&pc_pcm);
                            ch_proc.process_soundbar_pcm(&mut sb_pcm, frame.channels);
                            q_shaper.process_wireless_pcm(&mut sb_pcm, frame.channels);
                            frame.samples = sb_pcm;
                        }
                        #[cfg(not(windows))]
                        {
                            let _ = &mut pc_eq;
                            eq.process_in_place(&mut frame.samples, frame.channels);
                            ch_proc.process_soundbar_pcm(&mut frame.samples, frame.channels);
                            q_shaper.process_wireless_pcm(&mut frame.samples, frame.channels);
                        }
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
