//! Failure isolation guard and runtime activation switch for AirSend-DIY hooks.
//!
//! When upstream unit tests run standalone (`DIY_RUNTIME_ACTIVE == false`), all
//! hooks return `None` so upstream tests validate pristine upstream behavior.
//! When the desktop app starts (or DIY tests opt in), `activate_runtime()` enables
//! DIY low-latency and hot-switchable audio routing, wrapped in panic guards.

use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

static DIY_RUNTIME_ACTIVE: AtomicBool = AtomicBool::new(false);
static TIMER_1MS_ACTIVE: AtomicBool = AtomicBool::new(false);
static DATA_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
static LOGGED_ERRORS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

#[cfg(windows)]
fn enable_1ms_multimedia_timer() {
    #[link(name = "winmm")]
    extern "system" {
        fn timeBeginPeriod(uPeriod: u32) -> u32;
    }
    if !TIMER_1MS_ACTIVE.swap(true, Ordering::SeqCst) {
        unsafe {
            timeBeginPeriod(1);
        }
        tracing::info!("Windows 1ms multimedia timer activated (0-jitter audio pacing)");
    }
}

pub fn activate_runtime(data_dir: Option<PathBuf>) {
    #[cfg(windows)]
    enable_1ms_multimedia_timer();
    if let Some(dir) = data_dir {
        let lock = DATA_DIR.get_or_init(|| Mutex::new(None));
        if let Ok(mut slot) = lock.lock() {
            *slot = Some(dir);
        }
    }
    DIY_RUNTIME_ACTIVE.store(true, Ordering::SeqCst);
}

pub fn is_active() -> bool {
    DIY_RUNTIME_ACTIVE.load(Ordering::Relaxed)
}

pub fn data_dir() -> PathBuf {
    if let Some(lock) = DATA_DIR.get() {
        if let Ok(slot) = lock.lock() {
            if let Some(dir) = slot.clone() {
                return dir;
            }
        }
    }
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("com.airsend.app")
}

pub fn log_once(hook: &str, detail: &str) {
    let set = LOGGED_ERRORS.get_or_init(|| Mutex::new(HashSet::new()));
    let key = format!("{hook}:{detail}");
    if let Ok(mut guard) = set.lock() {
        if !guard.insert(key) {
            return;
        }
    }
    tracing::error!(hook, detail, "DIY hook isolated failure; falling back to upstream default");
}

/// Runs `f` only when DIY runtime is active, isolating any panic and returning `None` on failure.
pub fn guarded_active<T>(hook: &'static str, f: impl FnOnce() -> Option<T>) -> Option<T> {
    if !is_active() {
        return None;
    }
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(value) => value,
        Err(_) => {
            log_once(hook, "panic");
            None
        }
    }
}

#[cfg(test)]
static TEST_RUNTIME_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
pub fn with_active_for_test<T>(dir: PathBuf, f: impl FnOnce() -> T) -> T {
    let _serial = TEST_RUNTIME_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let prev = DIY_RUNTIME_ACTIVE.swap(true, Ordering::SeqCst);
    let lock = DATA_DIR.get_or_init(|| Mutex::new(None));
    let old_dir = lock.lock().unwrap().replace(dir);
    let result = catch_unwind(AssertUnwindSafe(f));
    *lock.lock().unwrap() = old_dir;
    DIY_RUNTIME_ACTIVE.store(prev, Ordering::SeqCst);
    match result {
        Ok(v) => v,
        Err(p) => std::panic::resume_unwind(p),
    }
}
