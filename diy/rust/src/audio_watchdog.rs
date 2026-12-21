//! Out-of-process fail-safe audio unmute watchdog (`audio_watchdog.rs`).
//!
//! Spawns a headless, 0%-CPU background guard (`AirSend-DIY.exe --diy-audio-watchdog <pid> <dir>`)
//! that blocks in the Windows kernel (`WaitForSingleObject`) on the main process handle.
//! Even if `AirSend-DIY.exe` exits via `exit(0)`, panics, crashes, or is force-terminated via
//! Task Manager (`TerminateProcess` / `Stop-Process -Force`), the watchdog wakes within <1 ms and
//! restores `FxSound.exe` / enhancer audio sessions and physical endpoint mute states automatically!

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

static WATCHDOG_SPAWNED: AtomicBool = AtomicBool::new(false);

/// Checks if the current process was launched as `--diy-audio-watchdog <parent_pid> <data_dir>`.
/// If so, blocks until `<parent_pid>` exits, runs `pc_audio::emergency_restore_all`, and returns `true`.
pub fn maybe_run_from_cli_args() -> bool {
    let mut args = std::env::args();
    let _exe = args.next();
    let Some(flag) = args.next() else {
        return false;
    };
    if flag != "--diy-audio-watchdog" {
        return false;
    }
    let Some(pid_str) = args.next() else {
        return true;
    };
    let Ok(parent_pid) = pid_str.parse::<u32>() else {
        return true;
    };
    let data_dir = args
        .next()
        .map(PathBuf::from)
        .unwrap_or_else(crate::guard::data_dir);

    #[cfg(windows)]
    wait_for_parent_and_restore(parent_pid, &data_dir);
    #[cfg(not(windows))]
    let _ = (parent_pid, data_dir);

    true
}

#[cfg(windows)]
fn wait_for_parent_and_restore(parent_pid: u32, data_dir: &Path) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
    };

    unsafe {
        if let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, parent_pid) {
            let _ = WaitForSingleObject(handle, INFINITE);
            let _ = CloseHandle(handle);
        }
    }
    // Parent process has exited or been killed — immediately restore all Windows audio states!
    crate::pc_audio::emergency_restore_all(data_dir);
}

/// Spawns the invisible out-of-process watchdog once per main application lifetime.
pub fn ensure_watchdog_spawned(data_dir: &Path) {
    if WATCHDOG_SPAWNED.swap(true, Ordering::SeqCst) {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        // Don't spawn inside cargo unit test runner binaries
        if exe
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.starts_with("airsend_diy-"))
        {
            return;
        }
        let pid = std::process::id().to_string();
        let dir_str = data_dir.to_string_lossy().to_string();
        let _ = std::process::Command::new(exe)
            .args(["--diy-audio-watchdog", &pid, &dir_str])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(not(windows))]
    let _ = data_dir;
}
