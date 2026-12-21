import type {
  AudioEndpoint,
  AudioOptions,
  Device,
  DiyRoutingConfig,
  LatencyPreset,
  PcAudioState,
  RunningAudioApp,
  SoundbarCommandPayload,
  SoundbarStatus,
  StreamingInfo,
  TuningPresetInfo,
} from "./types";

export const PREVIEW_PRESETS: LatencyPreset[] = [
  {
    id: "fast_250",
    label: "250ms 极速音乐",
    latency_ms: 250,
    description: "贴近 Q95K 9.1.4 无线后环绕物理下限，近距离无遮挡推荐",
  },
  {
    id: "balanced_320",
    label: "320ms 均衡推荐",
    latency_ms: 320,
    description: "低延迟且抗 Wi-Fi 突发抖动，日常听歌默认档",
  },
  {
    id: "stable_450",
    label: "450ms 高稳流畅",
    latency_ms: 450,
    description: "多设备高负载网络下依然连续零断音",
  },
  {
    id: "cinema_600",
    label: "600ms 影院抗抖",
    latency_ms: 600,
    description: "跨墙或信道拥挤环境下稳如磐石，仍比手机 AirPlay 快 3 倍",
  },
];

export const PREVIEW_TUNING_PRESETS: TuningPresetInfo[] = [
  {
    id: "reference",
    label: "原声直通",
    description: "5 段 0 dB 平直直通，还原母带原始混音",
    preamp_db: 0,
    bands_db: [0, 0, 0, 0, 0],
    hw_bass: 0,
    hw_treble: 0,
    hw_loudness: false,
    hw_postprocessing: true,
  },
  {
    id: "hifi_music",
    label: "Hi-Fi 音乐",
    description: "低频饱满弹性、人声温润、高频泛音通透（日常听歌首选）",
    preamp_db: -1,
    bands_db: [2.5, 1.5, 0.5, 1.5, 2.5],
    hw_bass: 2,
    hw_treble: 1.5,
    hw_loudness: true,
    hw_postprocessing: true,
  },
  {
    id: "super_bass",
    label: "澎湃超重低音",
    description: "大幅强化 60Hz 低音炮下潜与鼓点拳拳到肉冲击感",
    preamp_db: -2.5,
    bands_db: [6.5, 3.5, -0.5, 1, 1.5],
    hw_bass: 6,
    hw_treble: 1.5,
    hw_loudness: true,
    hw_postprocessing: true,
  },
  {
    id: "vocal",
    label: "清澈人声",
    description: "突出 910Hz–3.6kHz 人声结像与口型细节，收敛轰头低频",
    preamp_db: -1,
    bands_db: [-1.5, 0.5, 3.5, 2.5, 1.5],
    hw_bass: 0,
    hw_treble: 2,
    hw_loudness: false,
    hw_postprocessing: false,
  },
  {
    id: "cinema",
    label: "杜比影院环绕",
    description: "强化极低频氛围与高频空间定位，开启 Q95K 多声道环绕扩展",
    preamp_db: -2,
    bands_db: [5, 2, 1, 2.5, 3],
    hw_bass: 5,
    hw_treble: 3,
    hw_loudness: true,
    hw_postprocessing: true,
  },
  {
    id: "rock",
    label: "摇滚现场",
    description: "经典 V 型曲线，强化底鼓贝斯与电吉他失真金属质感",
    preamp_db: -2,
    bands_db: [4.5, 2, -1, 3, 3.5],
    hw_bass: 3.5,
    hw_treble: 2.5,
    hw_loudness: true,
    hw_postprocessing: true,
  },
  {
    id: "electronic",
    label: "电子 / ACG",
    description: "极速瞬态重低音 + 14kHz 晶莹空气感高频延伸",
    preamp_db: -2,
    bands_db: [5.5, 1.5, 0, 2.5, 4],
    hw_bass: 4.5,
    hw_treble: 3,
    hw_loudness: true,
    hw_postprocessing: true,
  },
  {
    id: "night",
    label: "夜间防扰柔音",
    description: "大幅削减穿墙低频震动，保留清晰中频对白与轻柔人声",
    preamp_db: 0,
    bands_db: [-6, -2.5, 2, 1, 0],
    hw_bass: -5,
    hw_treble: 0.5,
    hw_loudness: true,
    hw_postprocessing: false,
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
      model: "TCL Q95K 9.1.4 回音壁",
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
  multiDevice: true,
  localBuffer: true,
  pcAudio: {
    volume_pct: 42,
    muted: false,
    endpoint_id: "{0.0.0.00000000}.{763e4039-5bd3-49e9-8c33-2261a0daff37}",
  } as PcAudioState,
  audioOptions: {
    device_id: "{0.0.0.00000000}.{763e4039-5bd3-49e9-8c33-2261a0daff37}",
    mute_local: false,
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
    local_output: "sync",
    sync_delay_ms: 100,
    saved_hw_volume: 20,
    allow_full_volume: false,
    software_eq: {
      enabled: true,
      preset: "hifi_music",
      preamp_db: -1,
      bands_db: [2.5, 1.5, 0.5, 1.5, 2.5],
    },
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
