//! Windows WASAPI multi-process / exclude-process loopback audio mixer (`win_loopback.rs`).

use crate::settings::{AppTarget, RoutingMode};
use crate::win_scanner::{resolve_target_streams, ComScope, OwnedHandle, ProcInfo, StreamKey};
pub use crate::win_scanner::{list_running_audio_apps, RunningAudioApp};
use audio_capture::{CaptureFormat, CaptureSender, CapturedFrame};
use std::collections::{HashMap, VecDeque};
use std::mem::{size_of, ManuallyDrop};
use std::ptr;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::thread;
use std::time::{Duration, Instant};
use windows::{
    core::{implement, Interface, Result as WinResult, HRESULT, PROPVARIANT},
    Win32::{
        Media::Audio::*,
        System::{
            Com::{IAgileObject, IAgileObject_Impl},
            Threading::CreateEventW,
        },
    },
};

const CHUNK_FRAMES: usize = 352;
const REFRESH_INTERVAL: Duration = Duration::from_millis(900);
const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_QUEUE_FRAMES: usize = 6 * CHUNK_FRAMES;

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
    _event: OwnedHandle,
    proc_info: ProcInfo,
    samples: VecDeque<i16>,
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
                _event: ev,
                proc_info,
                samples: VecDeque::with_capacity(MAX_QUEUE_FRAMES * 2),
            })
        }
    }

    fn drain(&mut self, channels: usize) -> WinResult<()> {
        unsafe {
            while self.capture.GetNextPacketSize()? > 0 {
                let mut ptr_data = ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                self.capture
                    .GetBuffer(&mut ptr_data, &mut frames, &mut flags, None, None)?;
                let count = frames as usize * channels;
                if flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0 {
                    self.samples.clear();
                }
                let cap = MAX_QUEUE_FRAMES * channels;
                let kept = count.min(cap);
                let excess = (self.samples.len() + kept).saturating_sub(cap);
                self.samples.drain(..excess);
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
        Ok(())
    }
}

impl Drop for ProcStream {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

pub fn run_filtered_loopback(
    fmt: CaptureFormat,
    mode: RoutingMode,
    selected: Vec<AppTarget>,
    excluded: Vec<AppTarget>,
    sender: CaptureSender,
    running: &AtomicBool,
    waiting_flag: &AtomicBool,
) {
    let _com = ComScope::enter();
    let channels = usize::from(fmt.channels);
    let samples_per_chunk = CHUNK_FRAMES * channels;
    let period = Duration::from_secs_f64(CHUNK_FRAMES as f64 / f64::from(fmt.sample_rate));
    let mut streams: HashMap<StreamKey, ProcStream> = HashMap::new();
    let mut next_tick = Instant::now() + period;
    let mut next_refresh = Instant::now();
    let mut mix_buf = vec![0i64; samples_per_chunk];

    while running.load(Ordering::Relaxed) {
        let now = Instant::now();
        if now >= next_refresh {
            let desired = resolve_target_streams(mode, &selected, &excluded);
            streams.retain(|k, s| desired.get(k).is_some_and(|d| d.created == s.proc_info.created));
            for (key, proc_info) in desired {
                if !running.load(Ordering::Relaxed) {
                    return;
                }
                if let std::collections::hash_map::Entry::Vacant(slot) = streams.entry(key) {
                    match ProcStream::open(key, proc_info, fmt) {
                        Ok(s) => {
                            slot.insert(s);
                        }
                        Err(err) => {
                            tracing::debug!(pid = key.pid, %err, "skipping transient process loopback");
                        }
                    }
                }
            }
            next_refresh = Instant::now() + REFRESH_INTERVAL;
        }
        streams.retain(|_, s| s.proc_info.alive() && s.drain(channels).is_ok());
        waiting_flag.store(streams.is_empty(), Ordering::Relaxed);

        let now = Instant::now();
        if now < next_tick {
            thread::sleep((next_tick - now).min(Duration::from_millis(4)));
            continue;
        }
        let mut emitted = 0usize;
        while next_tick <= now && emitted < 6 {
            next_tick += period;
            emitted += 1;
            mix_buf.fill(0);
            for s in streams.values_mut() {
                if s.samples.len() >= samples_per_chunk {
                    for (acc, sample) in
                        mix_buf.iter_mut().zip(s.samples.drain(..samples_per_chunk))
                    {
                        *acc += i64::from(sample);
                    }
                }
            }
            let out: Vec<i16> = mix_buf
                .iter()
                .map(|&v| v.clamp(i16::MIN as i64, i16::MAX as i64) as i16)
                .collect();
            if matches!(
                sender.try_send(CapturedFrame::new(out, fmt.channels, fmt.sample_rate)),
                Err(crossbeam_channel::TrySendError::Disconnected(_))
            ) {
                return;
            }
        }
        if next_tick < now {
            next_tick = now + period;
        }
    }
}
