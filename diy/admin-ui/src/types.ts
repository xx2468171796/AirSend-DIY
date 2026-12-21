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

export interface SessionStatus {
  generation: number;
  mute_status: string;
  group_mode: boolean;
}

export interface ActivityEntry {
  id: string;
  at: string;
  actor: string;
  summary: string;
  target: string;
  result: "ok" | "warning" | "failed";
  detail?: string;
}

export type RoutingMode = "system_all" | "selected_apps" | "exclude_apps";
export type LocalOutput = "soundbar_only" | "sync";

export interface AppTarget {
  exe_name: string;
  display_name: string;
  last_path?: string | null;
}

export interface RunningAudioApp {
  exe_name: string;
  display_name: string;
  path: string;
  is_playing: boolean;
}

/** Matches Rust `dsp_eq::SoftwareEqConfig` */
export interface SoftwareEqConfig {
  enabled: boolean;
  preset: string;
  preamp_db: number;
  bands_db: [number, number, number, number, number];
  bands_10_db?: [number, number, number, number, number, number, number, number, number, number];
  bass_db: number;
  treble_db: number;
  balance: number;
  stereo_width: number;
  loudness: boolean;
  subsonic_filter?: boolean;
  dialog_clarity?: number;
  warmth?: number;
  night_drc?: number;
}

export interface TuningPresetInfo {
  id: string;
  label: string;
  description: string;
  preamp_db: number;
  bands_db: [number, number, number, number, number];
  bands_10_db?: [number, number, number, number, number, number, number, number, number, number];
  bass_db: number;
  treble_db: number;
  stereo_width: number;
  loudness: boolean;
  subsonic_filter?: boolean;
  dialog_clarity?: number;
  warmth?: number;
  night_drc?: number;
}

export interface AudioTelemetrySnapshot {
  updated_unix_ms: number;
  is_playing_audio: boolean;
  rms_dbfs: number;
  peak_dbfs: number;
  limiter_reduction_db: number;
  drc_gain_db: number;
  spectrum_labels: string[];
  spectrum_10_dbfs: number[];
  bass_to_vocal_ratio_db: number;
  ai_diagnosis: string[];
}

export interface PcAudioState {
  volume_pct: number;
  muted: boolean;
  endpoint_id: string;
  endpoint_name?: string;
  topology_kind?: "direct_physical" | "virtual_enhancer" | string;
  default_endpoint_name?: string;
  bridge_app_name?: string | null;
  topology_summary?: string;
}

export interface MicEndpointInfo {
  id: string;
  name: string;
  is_virtual: boolean;
}

export interface CalibrationReport {
  method: "mic_acoustic" | "hardware_model" | string;
  sync_delay_ms: number;
  sync_offset_ms: number;
  pc_latency_ms: number;
  soundbar_latency_ms: number;
  snr: number;
  mic_name: string;
  message: string;
}

export type StreamQualityMode = "lossless" | "high" | "balanced_wifi" | "weak_wifi";

export interface StreamQualityPresetInfo {
  id: StreamQualityMode;
  label: string;
  bitrate_hint: string;
  recommended_latency_ms: number;
  description: string;
}

export interface SpeakerChannelsConfig {
  front_left_pct: number;
  front_left_muted: boolean;
  center_pct: number;
  center_muted: boolean;
  front_right_pct: number;
  front_right_muted: boolean;
  subwoofer_pct: number;
  subwoofer_muted: boolean;
  surround_pct: number;
  surround_muted: boolean;
  crossover_hz?: number;
  surround_deharsh?: number;
}

export interface ReceiverVolumeItem {
  ip: string;
  port: number;
  name: string;
  volume: number;
}

export type PcEqMode = "bypass_pc" | "shared" | "independent_pc";

/** Matches Rust `settings::DiyRoutingConfig` */
export interface DiyRoutingConfig {
  mode: RoutingMode;
  selected_apps: AppTarget[];
  excluded_apps: AppTarget[];
  ultra_low_local_buffer: boolean;
  system_device_id: string | null;
  local_output: LocalOutput;
  preserve_native_fx?: boolean;
  sync_delay_ms: number;
  auto_sync_track: boolean;
  sync_offset_ms: number;
  sync_calibrated: boolean;
  calibration_mic_id?: string | null;
  saved_hw_volume?: number | null;
  allow_full_volume: boolean;
  pc_eq_mode?: PcEqMode;
  pc_software_eq?: SoftwareEqConfig;
  software_eq: SoftwareEqConfig;
  stream_quality: StreamQualityMode;
  speaker_channels: SpeakerChannelsConfig;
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
  tuning_presets: TuningPresetInfo[];
  quality_presets?: StreamQualityPresetInfo[];
  pc_audio?: PcAudioState | null;
  microphones?: MicEndpointInfo[];
  metronome_active?: boolean;
  telemetry?: AudioTelemetrySnapshot;
  ai_api_port?: number;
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

export function routesFor(discovered: ReadonlyMap<string, Device>, device: Device): Device[] {
  const routes = [...discovered.values()].filter((c) => deviceGroupKey(c) === device.id);
  if (routes.length === 0) return [device];
  routes.sort((a, b) => {
    if ((a.available === false) !== (b.available === false)) {
      return Number(a.available === false) - Number(b.available === false);
    }
    const preference = device.supports_airplay2 || device.kind === "homepod" ? isAirPlay : isRaop;
    return Number(preference(b)) - Number(preference(a));
  });
  return routes;
}

export function groupDevices(discovered: ReadonlyMap<string, Device>): Map<string, Device> {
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
  return known;
}
