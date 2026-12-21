//! Per-app Windows session mute so captured apps stay silent on the PC (`session_mute.rs`).
//!
//! Process loopback taps audio before the per-session mute, so muting e.g. QQMusic's
//! session silences the PC speakers while the soundbar keeps receiving it. A journal file
//! records muted executables so a crash never leaves apps muted forever. If muting turns
//! out to silence the capture as well, the muter verifies it, restores and disables itself.

use crate::win_scanner::{ComScope, ProcInfo};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use windows::{
    core::{Interface, HRESULT},
    Win32::{
        Media::Audio::*,
        System::Com::{CoCreateInstance, CLSCTX_ALL},
    },
};

static EPOCH: OnceLock<Instant> = OnceLock::new();
static LAST_SIGNAL_MS: AtomicU64 = AtomicU64::new(0);
/// Set when muting a session also silenced its capture; local sync playback must stay off then.
pub static MUTE_SILENCES_CAPTURE: AtomicBool = AtomicBool::new(false);

const VERIFY_AFTER: Duration = Duration::from_millis(1200);

fn now_ms() -> u64 {
    EPOCH.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

/// Called by the capture thread for every chunk it forwards.
pub fn note_signal(pcm: &[i16]) {
    if pcm.iter().any(|s| s.unsigned_abs() > 64) {
        LAST_SIGNAL_MS.store(now_ms(), Ordering::Relaxed);
    }
}

fn signal_within(ms: u64) -> bool {
    let last = LAST_SIGNAL_MS.load(Ordering::Relaxed);
    last != 0 && now_ms().saturating_sub(last) <= ms
}

pub fn journal_path(data_dir: &Path) -> PathBuf {
    data_dir.join("diy-muted-sessions.txt")
}

/// Visits every non-system audio session (active or inactive) of every active render device.
fn for_each_session(mut visit: impl FnMut(u32, &IAudioSessionControl2)) {
    unsafe {
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return;
        };
        let Ok(outputs) = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else { return };
        for idx in 0..outputs.GetCount().unwrap_or(0) {
            let Ok(dev) = outputs.Item(idx) else { continue };
            let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(list) = mgr.GetSessionEnumerator() else { continue };
            for s_idx in 0..list.GetCount().unwrap_or(0) {
                let Ok(sess) = list.GetSession(s_idx) else { continue };
                let Ok(ctrl2) = sess.cast::<IAudioSessionControl2>() else { continue };
                if ctrl2.IsSystemSoundsSession() != HRESULT(1) {
                    continue;
                }
                let mut pid = 0u32;
                if (ctrl2.vtable().GetProcessId)(ctrl2.as_raw(), &mut pid) == HRESULT(0)
                    && pid != 0
                    && pid != std::process::id()
                {
                    visit(pid, &ctrl2);
                }
            }
        }
    }
}

/// Unmutes sessions left muted by a previous run (crash / kill) and clears the journal.
pub fn restore_from_journal(journal: &Path) {
    let Ok(raw) = fs::read_to_string(journal) else { return };
    let paths: Vec<String> = raw.lines().map(|l| l.trim().to_ascii_lowercase()).filter(|l| !l.is_empty()).collect();
    if !paths.is_empty() {
        let _com = ComScope::enter();
        for_each_session(|pid, ctrl| {
            let Some(info) = ProcInfo::open(pid) else { return };
            if !paths.contains(&info.path.to_ascii_lowercase()) {
                return;
            }
            if let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() {
                unsafe {
                    if vol.GetMute().is_ok_and(|m| m.as_bool()) {
                        let _ = vol.SetMute(false, std::ptr::null());
                    }
                }
            }
        });
        tracing::info!(count = paths.len(), "Restored app sessions muted by a previous run");
    }
    let _ = fs::remove_file(journal);
}

pub struct SessionMuter {
    muted: Vec<(ISimpleAudioVolume, String)>,
    journal: PathBuf,
    disabled: bool,
    verify: Option<(Instant, bool)>,
}

impl SessionMuter {
    pub fn new(journal: PathBuf) -> Self {
        MUTE_SILENCES_CAPTURE.store(false, Ordering::Relaxed);
        Self { muted: Vec::new(), journal, disabled: false, verify: None }
    }

    /// Mutes every not-yet-muted session whose executable path satisfies `should_mute`.
    pub fn apply(&mut self, should_mute: &dyn Fn(&str) -> bool) {
        if self.disabled {
            return;
        }
        let had_signal = signal_within(400);
        let mut newly = 0usize;
        let muted = &mut self.muted;
        for_each_session(|pid, ctrl| {
            let Some(info) = ProcInfo::open(pid) else { return };
            if !should_mute(&info.path) {
                return;
            }
            let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() else { return };
            unsafe {
                if vol.GetMute().is_ok_and(|m| !m.as_bool())
                    && vol.SetMute(true, std::ptr::null()).is_ok()
                {
                    muted.push((vol, info.path.clone()));
                    newly += 1;
                }
            }
        });
        if newly > 0 {
            self.write_journal();
            if self.verify.is_none() {
                self.verify = Some((Instant::now(), had_signal));
            }
            tracing::info!(newly, total = self.muted.len(), "Muted captured app sessions on the PC");
        }
    }

    /// After muting, checks the capture still carries signal; otherwise restores and disables.
    pub fn check(&mut self) {
        let Some((at, had_signal)) = self.verify else { return };
        if at.elapsed() < VERIFY_AFTER {
            return;
        }
        self.verify = None;
        if had_signal && !signal_within(900) {
            tracing::warn!("Session mute silenced the capture too; restoring and disabling PC mute");
            self.release_all();
            self.disabled = true;
            MUTE_SILENCES_CAPTURE.store(true, Ordering::Relaxed);
        }
    }

    fn write_journal(&self) {
        let body: Vec<&str> = self.muted.iter().map(|(_, p)| p.as_str()).collect();
        let _ = fs::write(&self.journal, body.join("\n"));
    }

    pub fn release_all(&mut self) {
        for (vol, _) in self.muted.drain(..) {
            unsafe {
                if vol.GetMute().is_ok_and(|m| m.as_bool()) {
                    let _ = vol.SetMute(false, std::ptr::null());
                }
            }
        }
        let _ = fs::remove_file(&self.journal);
    }
}

impl Drop for SessionMuter {
    fn drop(&mut self) {
        self.release_all();
    }
}
