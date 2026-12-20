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
  {
    id: "ultra_50",
    label: "极速直连 (50 ms)",
    latency_ms: 50,
    description: "同房间几米无遮挡 Wi-Fi 6 首选，切歌与视频近乎有线零延迟",
  },
  {
    id: "music_80",
    label: "音乐低延迟 (80 ms · 推荐)",
    latency_ms: 80,
    description: "兼顾秒切歌响应与后台高负载抗抖动，比原生 AirPlay 快 25 倍",
  },
  {
    id: "video_120",
    label: "影音均衡 (120 ms)",
    latency_ms: 120,
    description: "适合边下载大文件边播放音频或看视频",
  },
  {
    id: "wall_250",
    label: "隔墙稳流 (250 ms)",
    latency_ms: 250,
    description: "跨房间或 2.4GHz 拥挤频段抗丢包档",
  },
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
      model: "TCL Q95K (StreamSDK AirPlay 2.7.1)",
      features: "0x0801C340,0xC05F8A00",
      supports_airplay2: true,
      available: true,
    },
    {
      id: "Study-HomePod-mini._airplay._tcp.local.",
      hardware_id: "a483e79b21c0",
      name: "书房 HomePod mini",
      host: "Study-HomePod-mini.local.",
      addresses: ["192.168.5.128"],
      port: 7000,
      kind: "homepod" as const,
      model: "AudioAccessory5,1",
      features: "0x4A7FDFD5,0xBC155FDE",
      supports_airplay2: true,
      available: true,
    },
  ] as Device[],
  activeStreams: [
    {
      ip: "192.168.5.109",
      port: 7000,
      name: "TCL Q95K-4953",
    },
  ] as StreamingInfo[],
  volume: 0.36,
  latencyMs: 80,
  multiDevice: true,
  localBuffer: true,
  audioOptions: {
    device_id: null,
    mute_local: false,
    legacy_timing: false,
  } as AudioOptions,
  audioEndpoints: [
    {
      id: "{0.0.0.00000000}.{763e4039-5bd3-49e9-8c33-2261a0daff37}",
      name: "Headphones (QCC3095-HIFI Audio)",
      is_default: true,
    },
    {
      id: "{0.0.0.00000000}.{91b42a10-2a4c-4c99-8d5e-3f2011a49e01}",
      name: "Realtek Digital Output (Realtek USB Audio)",
      is_default: false,
    },
  ] as AudioEndpoint[],
  diyConfig: {
    version: 1,
    mode: "system_all",
    selected_apps: [{ exe_name: "QQMusic.exe", label: "QQ 音乐" }],
    excluded_apps: [{ exe_name: "WeChat.exe", label: "微信" }],
    ultra_low_local_buffer: true,
  } as DiyRoutingConfig,
  runningApps: [
    {
      pid: 55312,
      exe_name: "QQMusic.exe",
      display_name: "QQ 音乐",
      exe_path: "C:\\Program Files\\Tencent\\QQMusic\\QQMusic.exe",
      window_title: "QQ音乐 - 周杰伦 晴天 (SQ无损)",
      active_audio: true,
    },
    {
      pid: 28416,
      exe_name: "chrome.exe",
      display_name: "Google Chrome",
      exe_path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      window_title: "哔哩哔哩 - 在线播放",
      active_audio: true,
    },
    {
      pid: 19204,
      exe_name: "WeChat.exe",
      display_name: "微信",
      exe_path: "C:\\Program Files\\Tencent\\WeChat\\WeChat.exe",
      window_title: "微信",
      active_audio: false,
    },
    {
      pid: 41088,
      exe_name: "PotPlayerMini64.exe",
      display_name: "PotPlayer 64-bit",
      exe_path: "C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe",
      window_title: "Dolby Atmos Demo 4K.mkv",
      active_audio: false,
    },
  ] as RunningAudioApp[],
  soundbar: {
    ip: "192.168.5.109",
    reachable: true,
    model: "TCL Q95K",
    power: "online",
    volume: 28,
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
