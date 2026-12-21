import type {
  AudioEndpoint,
  AudioOptions,
  Device,
  DiyRoutingConfig,
  LatencyPreset,
  MicEndpointInfo,
  PcAudioState,
  RunningAudioApp,
  SoundbarCommandPayload,
  SoundbarStatus,
  StreamQualityPresetInfo,
  StreamingInfo,
  TuningPresetInfo,
} from "./types";

export const PREVIEW_QUALITY_PRESETS: StreamQualityPresetInfo[] = [
  {
    id: "lossless",
    label: "原盘真无损 (CD 级 16-bit)",
    bitrate_hint: "~950 kbps · 100% 无损",
    recommended_latency_ms: 320,
    description: "44.1kHz/16-bit Apple ALAC 零压缩损失直通，音质超越蓝牙 3 倍以上（Wi-Fi 良好首选）",
  },
  {
    id: "high",
    label: "高清抗抖档 (14-bit 精简)",
    bitrate_hint: "~620 kbps · 包体积 -30%",
    recommended_latency_ms: 450,
    description: "TPDF 抖动 14-bit + 18kHz 滤波，听感与无损几乎无差别，适合轻度隔墙或多设备用网",
  },
  {
    id: "balanced_wifi",
    label: "弱网流畅档 (12-bit 省流)",
    bitrate_hint: "~420 kbps · 包体积 -50%",
    recommended_latency_ms: 600,
    description: "12-bit + 14.5kHz 频宽收敛，无线数据包体积减半，显著降低信道抢占导致的丢包重传",
  },
  {
    id: "weak_wifi",
    label: "极弱信号保连档 (高抗丢包)",
    bitrate_hint: "~260 kbps · 包体积 -65%",
    recommended_latency_ms: 1200,
    description: "10-bit 窄声场高压缩相关性编码，单包缩小至 ~350 字节，远距穿墙或路由器拥堵也能稳连不断音",
  },
];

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
  {
    id: "long_1200",
    label: "1200ms 宽裕缓冲",
    latency_ms: 1200,
    description: "远距离穿墙或多设备重度抢占信道时使用",
  },
  {
    id: "max_2000",
    label: "2000ms 满级稳流",
    latency_ms: 2000,
    description: "对齐苹果原生 AirPlay 2 秒大缓冲，极端网络也绝不断音",
  },
];

export const PREVIEW_TUNING_PRESETS: TuningPresetInfo[] = [
  {
    id: "reference",
    label: "原声直通",
    description: "0 dB 全频平直无染直通，100% 还原母带原始混音",
    preamp_db: 0,
    bands_db: [0, 0, 0, 0, 0],
    bass_db: 0,
    treble_db: 0,
    stereo_width: 100,
    loudness: false,
  },
  {
    id: "hifi_music",
    label: "Hi-Fi 音乐",
    description: "低频温暖Q弹、人声微甜贴耳、高频泛音通透（日常听歌首选）",
    preamp_db: 0,
    bands_db: [4.5, 2.5, 1.0, 2.5, 4.0],
    bass_db: 3.0,
    treble_db: 2.5,
    stereo_width: 115,
    loudness: true,
  },
  {
    id: "super_bass",
    label: "澎湃超重低音",
    description: "强力激发 Q95K 无线低音炮 60–85Hz 胸腔震动感与鼓点冲击力",
    preamp_db: -1.5,
    bands_db: [9.0, 5.0, -1.0, 2.0, 3.0],
    bass_db: 6.5,
    treble_db: 2.0,
    stereo_width: 120,
    loudness: true,
  },
  {
    id: "vocal",
    label: "清澈人声",
    description: "大幅削减轰头低频，显著拉近歌手口型结像、气息与吐字清晰度",
    preamp_db: 0.5,
    bands_db: [-4.5, -1.5, 5.0, 4.5, 2.5],
    bass_db: -3.0,
    treble_db: 3.0,
    stereo_width: 95,
    loudness: false,
  },
  {
    id: "cinema",
    label: "杜比影院宽广声场",
    description: "155% M/S 环绕声场扩展 + 深沉极低频氛围 + 清晰对白高频定位",
    preamp_db: -1.0,
    bands_db: [7.0, 3.0, 1.5, 3.5, 4.5],
    bass_db: 5.0,
    treble_db: 3.5,
    stereo_width: 155,
    loudness: true,
  },
  {
    id: "rock",
    label: "摇滚现场",
    description: "强烈 V 型曲线，底鼓贝斯凶猛有力、电吉他失真与镲片锋利明亮",
    preamp_db: -1.0,
    bands_db: [6.5, 3.0, -2.0, 4.5, 5.5],
    bass_db: 4.5,
    treble_db: 4.0,
    stereo_width: 130,
    loudness: true,
  },
  {
    id: "electronic",
    label: "电子 / ACG",
    description: "极速瞬态重低音 + 14kHz 晶莹空气感女声与合成器高频延伸",
    preamp_db: -1.0,
    bands_db: [7.5, 2.0, 0.5, 4.0, 6.5],
    bass_db: 5.0,
    treble_db: 4.5,
    stereo_width: 140,
    loudness: true,
  },
  {
    id: "night",
    label: "夜间防扰柔音",
    description: "强力滤除穿墙超低音震动 (-10dB)，保留柔和清晰的中频人声与对白",
    preamp_db: 1.0,
    bands_db: [-9.0, -4.5, 3.0, 2.0, -1.0],
    bass_db: -7.0,
    treble_db: 0.0,
    stereo_width: 100,
    loudness: false,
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
  activeStreams: [{ ip: "192.168.5.109", port: 7000, name: "TCL Q95K-4953" }] as StreamingInfo[],
  volume: 0.0631,
  latencyMs: 320,
  multiDevice: true,
  localBuffer: true,
  metronomeActive: false,
  microphones: [
    { id: "mic-1", name: "麦克风 (XIBERIA K06S Wireless)", is_virtual: false },
  ] as MicEndpointInfo[],
  pcAudio: {
    volume_pct: 42,
    muted: false,
    endpoint_id: "{0.0.0.00000000}.{763e4039-5bd3-49e9-8c33-2261a0daff37}",
    endpoint_name: "Headphones (QCC3095-HIFI Audio)",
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
    sync_delay_ms: 225,
    auto_sync_track: true,
    sync_offset_ms: -95,
    sync_calibrated: true,
    calibration_mic_id: "mic-1",
    saved_hw_volume: 20,
    allow_full_volume: false,
    software_eq: {
      enabled: true,
      preset: "hifi_music",
      preamp_db: 0,
      bands_db: [4.5, 2.5, 1.0, 2.5, 4.0],
      bass_db: 3.0,
      treble_db: 2.5,
      balance: 0,
      stereo_width: 115,
      loudness: true,
    },
    stream_quality: "lossless",
    speaker_channels: {
      front_left_pct: 100,
      front_left_muted: false,
      center_pct: 100,
      center_muted: false,
      front_right_pct: 100,
      front_right_muted: false,
      subwoofer_pct: 100,
      subwoofer_muted: false,
      surround_pct: 100,
      surround_muted: false,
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
  ] as RunningAudioApp[],
  soundbar: {
    ip: "192.168.5.109",
    reachable: true,
    model: "TCL Q95K",
    power: "online",
    volume: 20,
    max_volume: 75,
    muted: false,
    bass: 0,
    treble: 0,
    balance: 0,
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
      sb.volume = Math.max(0, Math.min(100, payload.volume));
      break;
    case "step_volume":
      sb.volume = Math.max(0, Math.min(100, sb.volume + payload.delta));
      break;
    case "set_mute":
      sb.muted = payload.muted;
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
    default:
      break;
  }
  previewState.soundbar = sb;
  return sb;
}
