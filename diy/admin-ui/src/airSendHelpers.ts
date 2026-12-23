import { invoke } from "@tauri-apps/api/core";
import { backend, isTauriRuntime } from "./ipc";
import { previewState } from "./previewMock";
import {
  groupDevices,
  primaryIpOf,
  routesFor,
  type AudioTelemetrySnapshot,
  type Device,
  type DiyRoutingConfig,
  type ReceiverVolumeItem,
  type SoundbarStatus,
  type SpeakerChannelsConfig,
  type StreamQualityMode,
  type StreamingInfo,
} from "./types";

export const DEFAULT_SPEAKER_CHANNELS: SpeakerChannelsConfig = {
  front_left_pct: 100,
  front_left_muted: false,
  center_pct: 100,
  center_muted: false,
  front_right_pct: 100,
  front_right_muted: false,
  subwoofer_pct: 100,
  subwoofer_muted: false,
  surround_pct: 80,
  surround_muted: false,
  crossover_hz: 120,
  surround_deharsh: 55,
};

export const DEFAULT_ROUTING: DiyRoutingConfig = {
  mode: "system_all",
  selected_apps: [{ exe_name: "qqmusic.exe", display_name: "QQ 音乐" }],
  excluded_apps: [
    { exe_name: "wechat.exe", display_name: "微信" },
    { exe_name: "weixin.exe", display_name: "微信新版" },
  ],
  ultra_low_local_buffer: true,
  system_device_id: null,
  local_output: "soundbar_only",
  preserve_native_fx: false,
  sync_delay_ms: 225,
  auto_sync_track: true,
  sync_offset_ms: -95,
  sync_calibrated: false,
  calibration_mic_id: null,
  saved_hw_volume: 20,
  allow_full_volume: false,
  software_eq: {
    enabled: true,
    preset: "reference",
    preamp_db: 0,
    bands_db: [0, 0, 0, 0, 0],
    bands_10_db: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass_db: 0,
    treble_db: 0,
    balance: 0,
    stereo_width: 100,
    loudness: false,
    subsonic_filter: false,
    dialog_clarity: 0,
    warmth: 0,
    night_drc: 0,
  },
  stream_quality: "lossless",
  speaker_channels: { ...DEFAULT_SPEAKER_CHANNELS },
};

export function hwVolFromAirplayScalar(scalar: number): number {
  if (scalar <= 0.001) return 0;
  const db = 20 * Math.log10(Math.min(1, Math.max(0.001, scalar)));
  return Math.round(Math.max(0, Math.min(100, (1 + db / 30) * 100)));
}

export async function saveSpeakerChannelsIpc(
  ch: SpeakerChannelsConfig,
): Promise<DiyRoutingConfig> {
  if (!isTauriRuntime()) {
    previewState.diyConfig = { ...previewState.diyConfig, speaker_channels: { ...ch } };
    return { ...previewState.diyConfig };
  }
  const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
    action: "set_speaker_channels",
    payload: ch,
  });
  return res.config;
}

export async function triggerSpeakerUnitTestIpc(unit: string): Promise<string> {
  if (!isTauriRuntime()) return `正在向「${unit}」发射独立声道定位测试音`;
  const res = await invoke<{ message: string }>("diy_dispatch", {
    action: "test_speaker_unit",
    payload: { unit },
  });
  return res.message;
}

export async function setStreamQualityIpc(
  quality: StreamQualityMode,
): Promise<DiyRoutingConfig> {
  if (!isTauriRuntime()) {
    previewState.diyConfig = { ...previewState.diyConfig, stream_quality: quality };
    return { ...previewState.diyConfig };
  }
  const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
    action: "set_stream_quality",
    payload: { quality },
  });
  return res.config;
}

export async function fetchReceiverVolumesIpc(): Promise<ReceiverVolumeItem[]> {
  if (!isTauriRuntime()) {
    return previewState.activeStreams.map((s) => ({ ...s, volume: previewState.volume }));
  }
  return invoke<ReceiverVolumeItem[]>("get_receiver_volumes");
}

export async function setSingleReceiverVolumeIpc(
  ip: string,
  port: number,
  pct: number,
  allowFull: boolean,
): Promise<number> {
  const scalar = airplayScalarForHwVol(pct, allowFull);
  if (!isTauriRuntime()) return scalar;
  return invoke<number>("set_receiver_volume", { ip, port, volume: scalar });
}

export async function fetchTelemetryIpc(): Promise<{
  telemetry: AudioTelemetrySnapshot;
  ai_api_port: number;
}> {
  if (!isTauriRuntime()) {
    return {
      ai_api_port: 18960,
      telemetry: {
        updated_unix_ms: Date.now(),
        is_playing_audio: true,
        rms_dbfs: -16.4,
        peak_dbfs: -2.8,
        limiter_reduction_db: 0,
        drc_gain_db: 0,
        spectrum_labels: ["31Hz", "62Hz", "125Hz", "250Hz", "500Hz", "1kHz", "2kHz", "4kHz", "8kHz", "16kHz"],
        spectrum_10_dbfs: [-24.2, -19.5, -21.8, -23.4, -22.1, -20.5, -21.2, -23.9, -26.4, -29.1],
        bass_to_vocal_ratio_db: 0.2,
        ai_diagnosis: ["实时 10 段频谱能量分布均衡，峰值余量健康，无削波失真"],
      },
    };
  }
  return invoke<{ telemetry: AudioTelemetrySnapshot; ai_api_port: number }>("diy_dispatch", {
    action: "get_telemetry",
    payload: null,
  });
}

export async function repairPcAudioIpc(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("diy_dispatch", { action: "repair_pc_audio", payload: null });
}

export async function togglePreserveNativeFxIpc(
  current: DiyRoutingConfig,
  preserve_native_fx: boolean,
): Promise<DiyRoutingConfig> {
  return backend.saveRouting({ ...current, preserve_native_fx });
}

export function airplayScalarForHwVol(pct: number, allowFull = false): number {
  const cap = allowFull ? 100 : 60;
  const clamped = Math.max(0, Math.min(cap, pct));
  if (clamped <= 0) return 0;
  const db = -30 * (1 - clamped / 100);
  return Math.min(1, Math.max(0.001, Math.pow(10, db / 20)));
}

export function pushLiveSoundbarVolume(opts: {
  pct: number;
  allowFull: boolean;
  streaming: boolean;
  reachable: boolean;
  targetIp?: string;
  onSoundbar: (sb: SoundbarStatus) => void;
}): void {
  const cap = opts.allowFull ? 100 : 60;
  const clamped = Math.max(0, Math.min(cap, opts.pct));
  const scalar = airplayScalarForHwVol(clamped, opts.allowFull);
  // Strictly send AirPlay RTSP volume FIRST, then lock exact integer volume via :8080 so slower
  // RTSP dB rounding never overwrites the exact 0..100 integer shown on LED & TCL Home mobile app!
  void (async () => {
    await backend.setStreamVolume(scalar, opts.streaming).catch(() => {});
    if (opts.reachable || opts.targetIp) {
      const sb = await backend
        .sendSoundbarCommand({ cmd: "set_volume", volume: clamped, ip: opts.targetIp })
        .catch(() => null);
      if (sb) opts.onSoundbar(sb);
    }
  })();
}

export async function commitSoundbarVolume(opts: {
  pct: number;
  routing: DiyRoutingConfig;
  streaming: boolean;
  reachable: boolean;
  targetIp?: string;
  onSoundbar: (sb: SoundbarStatus) => void;
}): Promise<{ clamped: number; saved: DiyRoutingConfig }> {
  const cap = opts.routing.allow_full_volume ? 100 : 60;
  const clamped = Math.max(0, Math.min(cap, opts.pct));
  const scalar = airplayScalarForHwVol(clamped, opts.routing.allow_full_volume);
  await backend.setStreamVolume(scalar, opts.streaming).catch(() => {});
  if (opts.reachable || opts.targetIp) {
    const sb = await backend.sendSoundbarCommand({
      cmd: "set_volume",
      volume: clamped,
      ip: opts.targetIp,
    });
    opts.onSoundbar(sb);
  }
  const saved = await backend.saveRouting({ ...opts.routing, saved_hw_volume: clamped });
  return { clamped, saved };
}

export function sortDevicesPreferSoundbar(
  items: Iterable<Device>,
  preferredIp?: string,
): Device[] {
  const score = (d: Device): number => {
    const ip = primaryIpOf(d);
    if (preferredIp && ip === preferredIp) return 0;
    const lower = `${d.name} ${d.model ?? ""}`.toLowerCase();
    if (lower.includes("tcl") || lower.includes("q95k") || lower.includes("q85")) return 1;
    if (d.supports_airplay2 && d.port === 7000) return 2;
    if (d.supports_airplay2) return 3;
    return 4;
  };
  return [...items].sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

export async function pinRememberedSoundbar(
  discovered: Map<string, Device>,
  syncKnownDevices: () => void,
): Promise<{ ip: string; port: number; name: string } | null> {
  const last = await backend.getLastDevice().catch(() => null);
  if (!last?.ip) return null;
  const already = [...discovered.values()].some((d) => d.addresses.includes(last.ip));
  if (!already) {
    const pinned = await backend.addManualDevice(last.ip, last.port, last.name).catch(() => null);
    if (pinned) {
      discovered.set(pinned.id, pinned);
      syncKnownDevices();
    }
  }
  return last;
}

export async function tryReconnectRememberedDevice(opts: {
  discovered: Map<string, Device>;
  syncKnownDevices: () => void;
  defaultLat: number;
  rememberedVol: number;
  allowFull: boolean;
  isCancelled: () => boolean;
  onTargetIp: (ip: string) => void;
  onBusy: (id: string | null) => void;
}): Promise<{ started: StreamingInfo; latencyMs: number; name: string; ip: string } | null> {
  const last = await backend.getLastDevice().catch(() => null);
  if (!last || opts.isCancelled()) return null;
  opts.onTargetIp(last.ip);

  const deadline = Date.now() + 3500;
  let found: Device | undefined;
  while (!found && Date.now() < deadline && !opts.isCancelled()) {
    found = [...groupDevices(opts.discovered).values()].find((d) => d.addresses.includes(last.ip));
    if (!found) await new Promise((r) => setTimeout(r, 250));
  }
  if (!found && !opts.isCancelled()) {
    found = await backend.addManualDevice(last.ip, last.port, last.name).catch(() => undefined);
    if (found) {
      opts.discovered.set(found.id, found);
      opts.syncKnownDevices();
    }
  }
  if (!found || opts.isCancelled()) return null;

  const prefs = await backend.getReceiverPreferences(found.id).catch(() => null);
  const useLat = prefs?.latency_ms ?? opts.defaultLat;
  const route = routesFor(opts.discovered, found)[0] ?? found;
  opts.onBusy(found.id);
  try {
    const useVol = airplayScalarForHwVol(opts.rememberedVol, opts.allowFull);
    const started = await backend.startStreaming({
      deviceId: route.id,
      ip: last.ip,
      port: route.port,
      name: found.name,
      volume: useVol,
      latencyMs: useLat,
    });
    await backend.patchReceiverPreferences(found.id, { volume: useVol }).catch(() => {});
    return { started, latencyMs: useLat, name: found.name, ip: last.ip };
  } finally {
    opts.onBusy(null);
  }
}
