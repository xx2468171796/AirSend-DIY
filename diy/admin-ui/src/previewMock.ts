import type {
  AudioEndpoint,
  AudioOptions,
  Device,
  DiyRoutingConfig,
  LatencyPreset,
  RunningAudioApp,
  SoundbarCommandPayload,
  SoundbarStatus,
  StreamingInfo,
} from "./types";

export const PREVIEW_PRESETS: LatencyPreset[] = [
  { id: "ultra_50", label: "50ms 极速", latency_ms: 50, description: "近距离 Wi-Fi 6 首选" },
  { id: "music_80", label: "80ms 音乐", latency_ms: 80, description: "切歌零感延迟" },
  { id: "rec_100", label: "100ms 推荐", latency_ms: 100, description: "超低延迟且极稳" },
  { id: "wall_200", label: "200ms 稳流", latency_ms: 200, description: "抗网络波动" },
];

export const previewState = {
  devices: [
    {
      id: "TCL Q95K-4953._airplay._tcp.local.",
      hardware_id: "cc6146154953",
      name: "TCL Q95K-4953",
      host: "TCL-Q95K-4953.local.",
      addresses: ["192.168.5.109"],
      port: 7000,
      kind: "otherairplay" as const,
      model: "TCL Q95K 回音壁",
      features: "0x0801C340,0xC05F8A00",
      supports_airplay2: true,
      available: true,
    },
  ] as Device[],
  activeStreams: [
    { ip: "192.168.5.109", port: 7000, name: "TCL Q95K-4953" },
  ] as StreamingInfo[],
  volume: 0.0631,
  latencyMs: 320,
  audioOptions: {
    device_id: null,
    mute_local: true,
    legacy_timing: false,
  } as AudioOptions,
  audioEndpoints: [
    {
      id: "{0.0.0.00000000}.{763e4039-5bd3-49e9-8c33-2261a0daff37}",
      name: "Headphones (QCC3095-HIFI Audio)",
      is_default: true,
    },
  ] as AudioEndpoint[],
  diyConfig: {
    mode: "selected_apps",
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
  } as DiyRoutingConfig,
  runningApps: [
    {
      exe_name: "qqmusic.exe",
      display_name: "QQ 音乐",
      path: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      is_playing: true,
    },
    {
      exe_name: "chrome.exe",
      display_name: "Google Chrome",
      path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      is_playing: true,
    },
    {
      exe_name: "wechat.exe",
      display_name: "微信",
      path: "C:\\Program Files\\Tencent\\WeChat\\WeChat.exe",
      is_playing: false,
    },
    {
      exe_name: "potplayermini64.exe",
      display_name: "PotPlayer",
      path: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
      is_playing: false,
    },
  ] as RunningAudioApp[],
  soundbar: {
    ip: "192.168.5.109",
    reachable: true,
    model: "TCL Q95K",
    power: "online",
    volume: 20,
    max_volume: 75,
    muted: false,
    bass: 2.0,
    treble: 1.5,
    balance: 0.0,
    loudness: true,
    eq_enabled: true,
    postprocessing: true,
    display_brightness: 50,
    standby_display: true,
  } as SoundbarStatus,
};

export function applyPreviewSoundbarCommand(payload: SoundbarCommandPayload): SoundbarStatus {
  const sb = { ...previewState.soundbar };
  if (payload.ip) sb.ip = payload.ip;
  switch (payload.cmd) {
    case "set_power":
      sb.power = payload.online ? "online" : "networkStandby";
      break;
    case "set_volume":
      sb.volume = Math.max(0, Math.min(sb.max_volume, payload.volume));
      break;
    case "step_volume":
      sb.volume = Math.max(0, Math.min(sb.max_volume, sb.volume + payload.delta));
      break;
    case "set_mute":
      sb.muted = payload.muted;
      break;
    case "set_bass":
      sb.bass = payload.bass;
      break;
    case "set_treble":
      sb.treble = payload.treble;
      break;
    case "set_balance":
      sb.balance = payload.balance;
      break;
    case "set_loudness":
      sb.loudness = payload.enabled;
      break;
    case "set_eq":
      sb.eq_enabled = payload.enabled;
      break;
    case "set_postprocessing":
      sb.postprocessing = payload.enabled;
      break;
    case "set_display_brightness":
      sb.display_brightness = payload.brightness;
      break;
    case "set_standby_display":
      sb.standby_display = payload.enabled;
      break;
    case "set_max_volume":
      sb.max_volume = payload.max_volume;
      break;
    case "media_transport":
      break;
  }
  previewState.soundbar = sb;
  return sb;
}
