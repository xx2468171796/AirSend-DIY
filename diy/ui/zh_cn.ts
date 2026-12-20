export const ZH_CN: Record<string, string> = {
  legacy_timing: "使用传统时钟同步模式 (NTP)",
  legacy_timing_hint: "当第三方音箱连接异常时可开启；停止播放后可切换，仅影响单台设备推流。",
  nav_tagline: "Windows 超低延迟无损投音 · DIY 版",
  nav_label: "主导航",
  nav_speakers: "音箱 / 回音壁",
  nav_audio: "音源与低延迟",
  nav_diagnostics: "运行诊断",
  language: "界面语言",
  speakers_intro: "选择局域网内的回音壁或 AirPlay 2 音箱（如 TCL Q95K）。",
  audio_intro: "自由选择输出哪些软件的声音，并调节内网超低延迟缓冲。",
  buffer_heading: "内网超低延迟缓冲控制",
  playback_heading: "当前无线输出",
  player_empty: "请先在左侧点击连接你的回音壁或音箱。",
  receiver_settings_empty: "连接回音壁后即可调节它的超低延迟缓冲。",

  audio_source: "整机模式监听声卡端点",
  audio_default: "系统默认输出设备",
  refresh: "刷新列表",
  audio_source_hint: "当处于「整机全部声音」模式时，采集该声卡上的混合音频。",
  mute_local: "推流时自动静音电脑本机喇叭",
  mute_hint: "防止电脑自身喇叭和回音壁同时发声产生回音；停止推流或退出时自动恢复。",
  mute_off: "电脑本机喇叭保持原样",
  mute_waiting_signal: "等待音频信号以测试本机静音…",
  mute_checking: "正在校验静音状态下的音频捕获…",
  mute_muted: "电脑本机已静音，回音壁正常出声",
  mute_unsupported: "当前声卡静音会切断采集，已自动恢复本机声音",
  mute_user_changed: "已保留你手动调整的音量或静音状态",
  group_first: "第一台音箱",
  stereo_pair: "立体声组合",
  group_second: "第二台音箱",
  mute_unavailable: "本机静音仅在 Windows 下可用",
  group_summary: "双音箱同步组群 (实验性)",
  stereo_pairs: "显示 Apple 家庭立体声配对组合",
  group_hint: "同时向两台支持 PTP 时钟的音箱同步推流；任一成员掉线时整组停止。",
  group_play: "启动双音箱同步播放",
  incomplete_pair: "配对不完整",
  auto_reconnect: "网络波动断连时自动重连该回音壁（最多重试 3 次）",
  check_updates: "查看上游版本",
  volume_unreadable: "回音壁未返回实时音量读数，已按滑块下发设置",
  feedback_failed: "回音壁心跳超时未响应",
  transport_failed: "局域网音频传输中断",
  receiver_unavailable: "该回音壁当前离线或不可达",
  session_cancelled: "操作已取消",
  session_recovering: "正在自动重连回音壁…",
  stop_before_source_change: "切换底层声卡端点前请先暂停（软件音源切换无需暂停）",
  group_requires_two_receivers: "请选择两台不同的设备",
  stop_before_group_change: "请先停止组群播放再更改成员",

  subtitle: "将 QQ 音乐、任意软件或整机电脑声音超低延迟无线输出到回音壁",
  scan: "扫描局域网设备",
  scan_searching: "正在扫描局域网…",
  devices_count_one: "发现 1 台设备",
  devices_count_other: "发现 {n} 台设备",
  connect: "连接",
  connecting: "正在连接…",
  disconnect: "断开",
  play_generic: "▶ 开始无线推流",
  play_to: "▶ 无线推流到 {name}",
  stop: "⏸ 停止推流",
  player_starting: "正在建立超低延迟通道…",
  player_playing: "正在超低延迟无损推流",
  multi_device: "允许同时推流到多台音箱",
  multi_device_hint: "开启后可在播放途中继续点击其他音箱加入同步输出。",
  switch_title: "切换无线输出设备",
  switch_message: "当前正在向 {from} 推流。切换后将断开 {from} 并改由 {to} 播放。",
  switch_confirm: "切换到 {name}",
  multi_off_title: "关闭多设备同时输出",
  multi_off_message: "将停止其他音箱并仅保留 {name} 继续播放。",
  multi_off_confirm: "仅保留 {name}",
  cancel: "取消",
  local_buffer: "启用本地微缓冲加速（近距离内网强烈推荐开启）",
  local_buffer_hint: "消除电脑本地 1~2 秒预攒队列，压缩至 8~32ms 极速直发。",
  local_buffer_error: "无法切换本地缓冲模式：{err}",
  local_buffer_stop: "请先停止播放再切换本地缓冲开关。",
  diagnostics_summary: "低延迟推流质量诊断",
  diagnostics_hint: "导出最近推流会话的端到端排队耗时 (P95)、UDP 重传与丢帧统计 JSON（不含 IP 与设备隐私）。",
  diagnostics_export: "导出诊断报告",
  diagnostics_ready: "诊断报告已生成下载",
  diagnostics_error: "导出诊断失败：{err}",
  volume: "输出音量",
  latency: "回音壁目标延迟上限",
  latency_lower: "⚡ 极致低延迟 (30~80ms)",
  latency_safer: "🛡 抗干扰稳流",
  latency_hint:
    "几米无遮挡局域网推荐 50~80 ms（切歌/暂停几乎零延迟，已解除原版 10 秒冷却锁与 100 ms 限制）。若偶有断音可调至 120~200 ms。",
  latency_confirm: "立即应用延迟",
  latency_current: "当前生效延迟",
  latency_pending: "待点击应用",
  latency_applying: "正在平滑重协商延迟…",
  latency_cooldown: "{seconds} 秒后可再次调整",
  latency_error: "应用延迟失败：{err}",
  capture_interrupted: "音频采集意外中断（声卡断开或驱动重置）",
  manual_heading: "按 IP 手动添加回音壁",
  manual_hint: "例如直接输入 192.168.5.109 或 192.168.5.109:7000（跨网段或路由器禁组播时适用）。",
  manual_endpoint_placeholder: "192.168.5.109[:7000]",
  manual_name_placeholder: "备注名（如 TCL Q95K）",
  manual_add: "手动添加",
  manual_checking: "正在探测…",
  manual_ok: "已添加：{name}",
  manual_need_ip: "请输入回音壁 IP 地址",
  reconnecting: "正在自动重连上次使用的 {name}…",
  cant_find: "暂未找到 {name}：{err}",
  error_prefix: "错误：{err}",
  vol_error_prefix: "音量调节失败：{err}",
  lang_toggle_to_en: "中文 / EN",
  lang_toggle_to_es: "ES / 中文",
  lang_toggle_title: "切换界面语言 (中文 / English / Español)",
};

export function registerDiyLocales(dicts: Record<string, Record<string, string>>): string {
  dicts["zh"] = ZH_CN;
  try {
    const saved = localStorage.getItem("airsend.lang");
    if (saved && dicts[saved]) return saved;
  } catch {
    // ignore storage errors
  }
  const nav = (typeof navigator !== "undefined" ? navigator.language : "zh").toLowerCase();
  if (nav.startsWith("zh")) return "zh";
  if (nav.startsWith("es")) return "es";
  return "zh";
}

export function nextDiyLang(current: string): "zh" | "en" | "es" {
  if (current === "zh") return "en";
  if (current === "en") return "es";
  return "zh";
}
