//! Windows WASAPI multi-process / exclude-process loopback audio mixer (`win_loopback.rs`).
//!
//! Architecture for zero-stutter real-time streaming:
//! - Process tree & COM audio session scanning runs on a separate background thread (`diy-proc-scanner`)
//!   and notifies the real-time audio thread ONLY when target root PIDs actually change.
//! - The real-time audio thread registers with Windows MMCSS (`Pro Audio`), never clears buffered PCM
//!   on transient `AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY`, uses hardware event-driven pacing when
//!   capturing a single process tree (e.g. `QQMusic.exe`), and uses 2-chunk pre-rolled mixing for 2+ apps.

use crate::settings::{AppTarget, RoutingMode};
use crate::win_scanner::{resolve_target_streams, ComScope, OwnedHandle, ProcInfo, StreamKey};
pub use crate::win_scanner::{list_running_audio_apps, RunningAudioApp};
use audio_capture::{CaptureFormat, CaptureSender, CapturedFrame};
use std::collections::{HashMap, VecDeque};
use std::mem::{size_of, ManuallyDrop};
use std::path::PathBuf;
use std::ptr;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::thread;
use std::time::{Duration, Instant};
use windows::{
    core::{implement, w, Interface, Result as WinResult, HRESULT, PROPVARIANT},
    Win32::{
        Foundation::WAIT_OBJECT_0,
        Media::Audio::*,
        System::{
            Com::{IAgileObject, IAgileObject_Impl},
            Threading::{
                AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, CreateEventW,
                WaitForSingleObject,
            },
        },
    },
};

const CHUNK_FRAMES: usize = 352;
const SCAN_INTERVAL: Duration = Duration::from_millis(2200);
const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_QUEUE_FRAMES: usize = 16 * CHUNK_FRAMES;
const PREROLL_CHUNKS: usize = 2;

pub(crate) struct MmcssGuard(Option<windows::Win32::Foundation::HANDLE>);
impl MmcssGuard {
    pub(crate) fn enter() -> Self {
        let mut task_idx = 0u32;
        let handle = unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &mut task_idx) }.ok();
        Self(handle)
    }
}
impl Drop for MmcssGuard {
    fn drop(&mut self) {
        if let Some(h) = self.0 {
            let _ = unsafe { AvRevertMmThreadCharacteristics(h) };
        }
    }
}

#[implement(IActivateAudioInterfaceCompletionHandler, IAgileObject)]
struct ActivationDone(mpsc::SyncSender<()>);
impl IAgileObject_Impl for ActivationDone {}
#[allow(non_snake_case)]
impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationDone {
    fn ActivateCompleted(&self, _: Option<&IActivateAudioInterfaceAsyncOperation>) -> WinResult<()> {
        let _ = self.0.try_send(());
        Ok(())
    }
}

fn activate_process_client(pid: u32, exclude: bool) -> Result<IAudioClient, String> {
    use windows_core::imp::{BLOB, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
    let mode = if exclude {
        PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
    } else {
        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
    };
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: mode,
            },
        },
    };
    let variant = ManuallyDrop::new(unsafe {
        PROPVARIANT::from_raw(windows_core::imp::PROPVARIANT {
            Anonymous: PROPVARIANT_0 {
                Anonymous: PROPVARIANT_0_0 {
                    vt: 65,
                    wReserved1: 0,
                    wReserved2: 0,
                    wReserved3: 0,
                    Anonymous: PROPVARIANT_0_0_0 {
                        blob: BLOB {
                            cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                            pBlobData: (&mut params as *mut AUDIOCLIENT_ACTIVATION_PARAMS).cast(),
                        },
                    },
                },
            },
        })
    });
    let (tx, rx) = mpsc::sync_channel(1);
    let cb: IActivateAudioInterfaceCompletionHandler = ActivationDone(tx).into();
    let op = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*variant),
            &cb,
        )
    }
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(ACTIVATION_TIMEOUT)
        .map_err(|_| "process_loopback_timeout".to_string())?;
    let mut hr = HRESULT(0);
    let mut unk = None;
    unsafe { op.GetActivateResult(&mut hr, &mut unk) }.map_err(|e| e.to_string())?;
    hr.ok().map_err(|e| e.to_string())?;
    unk.ok_or_else(|| "empty_audio_client".to_string())?
        .cast()
        .map_err(|e| e.to_string())
}

struct ProcStream {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    event: OwnedHandle,
    proc_info: ProcInfo,
    samples: VecDeque<i16>,
    primed: bool,
    empty_ticks: u32,
}

impl ProcStream {
    fn open(key: StreamKey, proc_info: ProcInfo, fmt: CaptureFormat) -> Result<Self, String> {
        let client = activate_process_client(key.pid, key.exclude)?;
        let wf = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: fmt.channels,
            nSamplesPerSec: fmt.sample_rate,
            nAvgBytesPerSec: fmt.sample_rate * u32::from(fmt.channels) * 2,
            nBlockAlign: fmt.channels * 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        unsafe {
            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, &wf, None)
                .map_err(|e| e.to_string())?;
            let ev = OwnedHandle(CreateEventW(None, false, false, None).map_err(|e| e.to_string())?);
            client.SetEventHandle(ev.0).map_err(|e| e.to_string())?;
            let capture = client.GetService::<IAudioCaptureClient>().map_err(|e| e.to_string())?;
            client.Start().map_err(|e| e.to_string())?;
            Ok(Self {
                client,
                capture,
                event: ev,
                proc_info,
                samples: VecDeque::with_capacity(MAX_QUEUE_FRAMES * 2),
                primed: false,
                empty_ticks: 0,
            })
        }
    }

    /// Drains available WASAPI packets without discarding queued PCM on transient discontinuity flags.
    fn drain(&mut self, channels: usize) -> WinResult<usize> {
        let mut total_frames = 0usize;
        unsafe {
            while self.capture.GetNextPacketSize()? > 0 {
                let mut ptr_data = ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                self.capture
                    .GetBuffer(&mut ptr_data, &mut frames, &mut flags, None, None)?;
                let count = frames as usize * channels;
                total_frames += frames as usize;
                let cap = MAX_QUEUE_FRAMES * channels;
                let kept = count.min(cap);
                let excess = (self.samples.len() + kept).saturating_sub(cap);
                if excess > 0 {
                    self.samples.drain(..excess);
                }
                if ptr_data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    self.samples.resize(self.samples.len() + kept, 0);
                } else {
                    let bytes =
                        std::slice::from_raw_parts(ptr_data.add((count - kept) * 2), kept * 2);
                    self.samples
                        .extend(bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
                }
                self.capture.ReleaseBuffer(frames)?;
            }
        }
        Ok(total_frames)
    }
}

impl Drop for ProcStream {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

/// What one filtered capture leg captures (never mutes Windows app sessions so process loopback stays full-scale).
pub struct FilterPlan {
    pub mode: RoutingMode,
    pub selected: Vec<AppTarget>,
    pub excluded: Vec<AppTarget>,
    pub exclude_self: bool,
    pub mute_sessions: bool,
    pub mute_journal: PathBuf,
}

fn spawn_background_scanner(
    plan: FilterPlan,
    stop: std::sync::Arc<AtomicBool>,
) -> (mpsc::Receiver<HashMap<StreamKey, u64>>, thread::JoinHandle<()>) {
    let (tx, rx) = mpsc::channel();
    let handle = thread::Builder::new()
        .name("diy-proc-scanner".into())
        .spawn(move || {
            let _com = ComScope::enter();
            let mut last_snapshot: Option<HashMap<StreamKey, u64>> = None;
            while stop.load(Ordering::Relaxed) {
                let resolved: HashMap<StreamKey, u64> =
                    resolve_target_streams(plan.mode, &plan.selected, &plan.excluded, plan.exclude_self)
                        .into_iter()
                        .map(|(k, info)| (k, info.created))
                        .collect();
                if last_snapshot.as_ref() != Some(&resolved) {
                    last_snapshot = Some(resolved.clone());
                    if tx.send(resolved).is_err() {
                        break;
                    }
                }
                let deadline = Instant::now() + SCAN_INTERVAL;
                while stop.load(Ordering::Relaxed) && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(80));
                }
            }
        })
        .expect("spawn diy-proc-scanner");
    (rx, handle)
}

struct LoopbackDspChain {
    eq: crate::dsp_eq::RealtimeEqProcessor,
    pc_eq: crate::pc_dsp::PcDacProcessor,
    channels: crate::speaker_channels::SpeakerChannelProcessor,
    quality: crate::stream_quality::StreamQualityShaper,
}

impl LoopbackDspChain {
    fn new(sample_rate: u32) -> Self {
        Self {
            eq: crate::dsp_eq::RealtimeEqProcessor::new(sample_rate),
            pc_eq: crate::pc_dsp::PcDacProcessor::new(sample_rate),
            channels: crate::speaker_channels::SpeakerChannelProcessor::new(sample_rate),
            quality: crate::stream_quality::StreamQualityShaper::new(sample_rate),
        }
    }
}

fn send_chunk(
    sender: &CaptureSender,
    pcm: Vec<i16>,
    fmt: CaptureFormat,
    dsp: &mut LoopbackDspChain,
) -> bool {
    let (mut sb_pcm, mut pc_pcm) = crate::auto_calibrate::route_chunk(pcm);
    dsp.eq.process_in_place(&mut sb_pcm, fmt.channels);
    dsp.pc_eq.process_pc_pcm(&mut pc_pcm, fmt.channels);
    crate::local_sync::feed(&pc_pcm);
    dsp.channels.process_soundbar_pcm(&mut sb_pcm, fmt.channels);
    dsp.quality.process_wireless_pcm(&mut sb_pcm, fmt.channels);
    !matches!(
        sender.try_send(CapturedFrame::new(sb_pcm, fmt.channels, fmt.sample_rate)),
        Err(crossbeam_channel::TrySendError::Disconnected(_))
    )
}

fn sync_desired_streams(
    streams: &mut HashMap<StreamKey, ProcStream>,
    desired: HashMap<StreamKey, u64>,
    fmt: CaptureFormat,
    running: &AtomicBool,
) {
    streams.retain(|k, s| desired.get(k) == Some(&s.proc_info.created));
    for (key, expected_created) in desired {
        if streams.contains_key(&key) || !running.load(Ordering::Relaxed) {
            continue;
        }
        let opened = if key.exclude {
            ProcInfo::open_any(key.pid)
        } else {
            ProcInfo::open(key.pid)
        };
        if let Some(info) = opened {
            if info.created == expected_created {
                if let Ok(s) = ProcStream::open(key, info, fmt) {
                    streams.insert(key, s);
                }
            }
        }
    }
}

fn step_single_stream(
    streams: &mut HashMap<StreamKey, ProcStream>,
    channels: usize,
    samples_per_chunk: usize,
    last_real_emit: &mut Instant,
    sender: &CaptureSender,
    fmt: CaptureFormat,
    dsp: &mut LoopbackDspChain,
) -> bool {
    let s = streams.values_mut().next().unwrap();
    let wait_res = unsafe { WaitForSingleObject(s.event.0, 8) };
    if wait_res == WAIT_OBJECT_0 || s.samples.len() >= samples_per_chunk {
        if s.drain(channels).is_err() {
            streams.clear();
            return true;
        }
        while s.samples.len() >= samples_per_chunk {
            let chunk: Vec<i16> = s.samples.drain(..samples_per_chunk).collect();
            *last_real_emit = Instant::now();
            if !send_chunk(sender, chunk, fmt, dsp) {
                return false;
            }
        }
    } else if last_real_emit.elapsed() >= Duration::from_millis(160) {
        *last_real_emit = Instant::now() - Duration::from_millis(152);
        if !send_chunk(sender, vec![0i16; samples_per_chunk], fmt, dsp) {
            return false;
        }
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn step_mixed_streams(
    streams: &mut HashMap<StreamKey, ProcStream>,
    channels: usize,
    samples_per_chunk: usize,
    period: Duration,
    next_tick: &mut Instant,
    mix_buf: &mut [i64],
    sender: &CaptureSender,
    fmt: CaptureFormat,
    dsp: &mut LoopbackDspChain,
) -> bool {
    let mut failed_keys = Vec::new();
    for (&k, s) in streams.iter_mut() {
        if s.drain(channels).is_err() {
            failed_keys.push(k);
        } else if s.samples.len() >= samples_per_chunk * PREROLL_CHUNKS {
            s.primed = true;
            s.empty_ticks = 0;
        }
    }
    for k in failed_keys {
        streams.remove(&k);
    }

    let now = Instant::now();
    if now < *next_tick {
        thread::sleep((*next_tick - now).min(Duration::from_millis(2)));
        return true;
    }
    let mut emitted = 0usize;
    while *next_tick <= now && emitted < 3 {
        *next_tick += period;
        emitted += 1;
        mix_buf.fill(0);
        for s in streams.values_mut() {
            if s.primed && s.samples.len() >= samples_per_chunk {
                s.empty_ticks = 0;
                for (acc, sample) in mix_buf.iter_mut().zip(s.samples.drain(..samples_per_chunk)) {
                    *acc += i64::from(sample);
                }
            } else if s.primed {
                s.empty_ticks += 1;
                if s.empty_ticks > 5 {
                    s.primed = false;
                }
            }
        }
        let out: Vec<i16> = mix_buf
            .iter()
            .map(|&v| v.clamp(i16::MIN as i64, i16::MAX as i64) as i16)
            .collect();
        if !send_chunk(sender, out, fmt, dsp) {
            return false;
        }
    }
    if *next_tick < now {
        *next_tick = now + period;
    }
    true
}

pub fn run_filtered_loopback(
    fmt: CaptureFormat,
    plan: FilterPlan,
    sender: CaptureSender,
    running: &AtomicBool,
    waiting_flag: &AtomicBool,
) {
    let _com = ComScope::enter();
    let _mmcss = MmcssGuard::enter();
    let scanner_alive = std::sync::Arc::new(AtomicBool::new(true));
    let (scan_rx, scan_handle) = spawn_background_scanner(plan, scanner_alive.clone());

    let channels = usize::from(fmt.channels);
    let samples_per_chunk = CHUNK_FRAMES * channels;
    let period = Duration::from_secs_f64(CHUNK_FRAMES as f64 / f64::from(fmt.sample_rate));
    let mut dsp = LoopbackDspChain::new(fmt.sample_rate);
    let mut streams: HashMap<StreamKey, ProcStream> = HashMap::new();
    if let Ok(initial) = scan_rx.recv_timeout(Duration::from_millis(250)) {
        sync_desired_streams(&mut streams, initial, fmt, running);
    }
    let mut next_tick = Instant::now() + period;
    let mut last_real_emit = Instant::now();
    let mut mix_buf = vec![0i64; samples_per_chunk];

    while running.load(Ordering::Relaxed) {
        while let Ok(desired) = scan_rx.try_recv() {
            sync_desired_streams(&mut streams, desired, fmt, running);
            next_tick = Instant::now() + period;
        }
        streams.retain(|_, s| s.proc_info.alive());
        waiting_flag.store(streams.is_empty(), Ordering::Relaxed);

        let keep_going = if streams.len() == 1 {
            step_single_stream(
                &mut streams,
                channels,
                samples_per_chunk,
                &mut last_real_emit,
                &sender,
                fmt,
                &mut dsp,
            )
        } else {
            step_mixed_streams(
                &mut streams,
                channels,
                samples_per_chunk,
                period,
                &mut next_tick,
                &mut mix_buf,
                &sender,
                fmt,
                &mut dsp,
            )
        };
        if !keep_going {
            break;
        }
    }

    scanner_alive.store(false, Ordering::Relaxed);
    let _ = scan_handle.join();
}
