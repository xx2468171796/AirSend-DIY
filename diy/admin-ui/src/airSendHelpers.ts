import { backend } from "./ipc";
import {
  groupDevices,
  routesFor,
  type Device,
  type DiyRoutingConfig,
  type SoundbarStatus,
  type StreamingInfo,
} from "./types";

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
    bass_db: 0,
    treble_db: 0,
    balance: 0,
    stereo_width: 100,
    loudness: false,
  },
};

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
  void backend.setStreamVolume(scalar, opts.streaming).catch(() => {});
  if (opts.reachable || opts.targetIp) {
    void backend
      .sendSoundbarCommand({ cmd: "set_volume", volume: clamped, ip: opts.targetIp })
      .then(opts.onSoundbar)
      .catch(() => {});
  }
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
