export type DeviceKind = "homepod" | "appletv" | "airportexpress" | "otherairplay";

export interface Device {
  id: string;
  hardware_id: string | null;
  name: string;
  host: string;
  addresses: string[];
  port: number;
  kind: DeviceKind;
  model: string | null;
  features: string | null;
  supports_airplay2: boolean;
  available?: boolean;
  manual?: boolean;
  group_id?: string | null;
  tight_sync_id?: string | null;
  group_name?: string | null;
  is_group_leader?: boolean;
  member_ids?: string[];
  member_names?: string[];
  pair_complete?: boolean;
}

export interface StreamingInfo {
  ip: string;
  port: number;
  name: string;
}

export interface PersistedDevice {
  ip: string;
  port: number;
  name: string;
}

export interface AudioEndpoint {
  id: string;
  name: string;
  is_default: boolean;
}

export interface AudioOptions {
  device_id: string | null;
  mute_local: boolean;
  legacy_timing: boolean;
}

export interface ReceiverPreferences {
  volume: number;
  latency_ms: number;
  reconnect: boolean;
}

export interface ReceiverVolume {
  ip: string;
  port: number;
  volume: number;
  readable: boolean;
}

export interface SessionStatus {
  generation: number;
  mute_status: string;
  group_mode?: boolean;
}

export type RoutingMode = "system_all" | "selected_apps" | "exclude_apps";

export interface AppTarget {
  exe_name: string;
  label?: string | null;
}

export interface RunningAudioApp {
  pid: number;
  exe_name: string;
  display_name: string;
  exe_path: string;
  window_title: string;
  active_audio: boolean;
}

export interface DiyRoutingConfig {
  version: number;
  mode: RoutingMode;
  selected_apps: AppTarget[];
  excluded_apps: AppTarget[];
  ultra_low_local_buffer: boolean;
}

export interface LatencyPreset {
  id: string;
  label: string;
  latency_ms: number;
  description: string;
}

export interface DiyState {
  config: DiyRoutingConfig;
  running_apps: RunningAudioApp[];
  latency_presets: LatencyPreset[];
  default_latency_ms: number;
  min_latency_ms: number;
}

export interface SoundbarStatus {
  ip: string;
  reachable: boolean;
  model: string;
  power: string;
  volume: number;
  max_volume: number;
  muted: boolean;
  bass: number;
  treble: number;
  balance: number;
  loudness: boolean;
  eq_enabled: boolean;
  postprocessing: boolean;
  display_brightness: number;
  standby_display: boolean;
}

export type SoundbarCommandPayload =
  | { cmd: "set_power"; online: boolean; ip?: string }
  | { cmd: "set_volume"; volume: number; ip?: string }
  | { cmd: "step_volume"; delta: number; ip?: string }
  | { cmd: "set_mute"; muted: boolean; ip?: string }
  | { cmd: "set_bass"; bass: number; ip?: string }
  | { cmd: "set_treble"; treble: number; ip?: string }
  | { cmd: "set_balance"; balance: number; ip?: string }
  | { cmd: "set_loudness"; enabled: boolean; ip?: string }
  | { cmd: "set_eq"; enabled: boolean; ip?: string }
  | { cmd: "set_postprocessing"; enabled: boolean; ip?: string }
  | { cmd: "set_display_brightness"; brightness: number; ip?: string }
  | { cmd: "set_standby_display"; enabled: boolean; ip?: string }
  | { cmd: "set_max_volume"; max_volume: number; ip?: string }
  | { cmd: "media_transport"; action: string; ip?: string };

export interface ActivityEntry {
  id: string;
  at: number;
  actor: string;
  summary: string;
  target: string;
  result: "ok" | "warning" | "failed";
  detail?: string;
}

function isRaop(device: Device): boolean {
  return device.id.toLowerCase().includes("._raop._tcp.");
}

function isAirPlay(device: Device): boolean {
  return device.id.toLowerCase().includes("._airplay._tcp.");
}

function cleanDisplayName(device: Device): string {
  return isRaop(device) ? device.name.replace(/^[0-9a-f:-]{12,17}@/i, "") : device.name;
}

export function primaryIpOf(device: Device): string {
  return device.addresses.find((a) => !a.includes(":")) ?? device.addresses[0] ?? device.host;
}

export function deviceGroupKey(device: Device): string {
  if (!isRaop(device) && !isAirPlay(device)) return device.id;
  if (device.hardware_id) return `hardware:${device.hardware_id}`;
  return `host:${device.host.toLowerCase()}|${cleanDisplayName(device).toLowerCase()}`;
}

export function routesFor(
  discovered: ReadonlyMap<string, Device>,
  device: Device,
  preferred: Device | null = null,
): Device[] {
  const routes = [...discovered.values()].filter((c) => deviceGroupKey(c) === device.id);
  if (routes.length === 0) return [device];
  routes.sort((a, b) => {
    if ((a.available === false) !== (b.available === false)) {
      return Number(a.available === false) - Number(b.available === false);
    }
    const preference = device.supports_airplay2 || device.kind === "homepod" ? isAirPlay : isRaop;
    return Number(preference(b)) - Number(preference(a));
  });
  if (preferred && routes.some((d) => d.id === preferred.id && d.available !== false)) {
    routes.sort((a, b) => Number(b.id === preferred.id) - Number(a.id === preferred.id));
  }
  return routes;
}

export function groupDevices(
  discovered: ReadonlyMap<string, Device>,
  stereo = false,
): Map<string, Device> {
  const groups = new Map<string, Device[]>();
  for (const device of discovered.values()) {
    const key = deviceGroupKey(device);
    const list = groups.get(key) ?? [];
    list.push(device);
    groups.set(key, list);
  }
  const known = new Map<string, Device>();
  for (const [key, list] of groups) {
    const first = list[0];
    if (!first) continue;
    const presentation = list.find(isAirPlay) ?? first;
    const supportsAp2 = list.some((d) => d.supports_airplay2);
    const transport =
      supportsAp2 || presentation.kind === "homepod"
        ? (list.find(isAirPlay) ?? first)
        : (list.find(isRaop) ?? first);
    known.set(key, {
      ...transport,
      id: key,
      name: cleanDisplayName(presentation),
      kind: presentation.kind,
      model: presentation.model ?? transport.model,
      features: transport.features ?? presentation.features,
      supports_airplay2: supportsAp2,
      available: list.some((d) => d.available !== false),
    });
  }
  if (stereo) {
    const pairs = new Map<string, Device[]>();
    for (const device of known.values()) {
      if (device.kind !== "homepod" || !device.tight_sync_id) continue;
      const members = pairs.get(device.tight_sync_id) ?? [];
      members.push(device);
      pairs.set(device.tight_sync_id, members);
    }
    for (const [id, members] of pairs) {
      const lead = members[0];
      if (!lead) continue;
      members.sort(
        (a, b) =>
          Number(Boolean(b.is_group_leader)) - Number(Boolean(a.is_group_leader)) ||
          a.id.localeCompare(b.id),
      );
      const memberIds = members
        .map((d) => routesFor(discovered, d)[0]?.id)
        .filter((v): v is string => Boolean(v));
      for (const member of members) known.delete(member.id);
      known.set(`stereo:${id}`, {
        ...lead,
        id: `stereo:${id}`,
        name: members.find((d) => d.group_name)?.group_name ?? members.map((d) => d.name).join(" + "),
        member_ids: memberIds,
        member_names: members.map((d) => d.name),
        pair_complete: members.length === 2 && members.every((d) => d.available !== false),
      });
    }
  }
  return known;
}
