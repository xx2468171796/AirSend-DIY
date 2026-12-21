import { backend } from "./ipc";
import { groupDevices, routesFor, type Device, type DiyRoutingConfig, type StreamingInfo } from "./types";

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
  sync_delay_ms: 100,
  saved_hw_volume: 20,
  allow_full_volume: false,
  software_eq: {
    enabled: true,
    preset: "reference",
    preamp_db: 0,
    bands_db: [0, 0, 0, 0, 0],
  },
};

export function airplayScalarForHwVol(pct: number, allowFull = false): number {
  const cap = allowFull ? 100 : 60;
  const clamped = Math.max(0, Math.min(cap, pct));
  if (clamped <= 0) return 0;
  const db = -30 * (1 - clamped / 100);
  return Math.min(1, Math.max(0.001, Math.pow(10, db / 20)));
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
