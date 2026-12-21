# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无损无线音频推流与回音壁直控桌面端（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirPlay;2.7.1` / `AirTunes/366.0`，控制端口 `8080` StreamUnlimited StreamSDK)；本机默认 `eConsole` 为 `FxSound Speakers`，物理声卡端点为 `Headphones (QCC3095-HIFI Audio)`，物理麦克风为 `麦克风 (XIBERIA K06S Wireless)`。
- **核心能力与关键踩坑铁律**：
  1. **AirPlay 2 零断音协议栈**：`PT=84` 发送线程实时 NTP 打戳与去重；Q95K 9.1.4 无线后环绕物理底线 ~220ms，`SETUP latencyMax = max(2500ms, latency_ms + 1000ms)`（2000ms 档自动分配 3000ms 环形缓冲防溢出），由 `PT=84` 支持 `250 / 320(默认) / 450 / 600 / 1200 / 2000 ms` 全量程缓冲调节。
  2. **回音壁实时音量控制**：推流期间调节回音壁音量**必须同时发送 AirPlay RTSP `SET_PARAMETER volume`（`set_stream_volume(..., streaming=true)`）与 `8080` `player:volume` + `settings:/mediaPlayer/volume`**，并在滑块拖动过程中按 100ms 节流实时下发；当目标音量超过历史 `player:maxVolume`（如 55）时自动抬升上限，默认 `20%` 记忆、`60%` 安全保护（可开关解锁 `100%`）。
  3. **64 位 10 段 0.1dB 精细母带调音引擎与 AI 实时监控直控接口 (`dsp_eq.rs` + `dsp_telemetry.rs` + `ai_api.rs`)**：**Q95K 的 `8080` `ui:/settings/audio/tone` 与 `eq` 在固件中为 `disabled: true` 空节点**！统一由本机 44.1kHz 64-bit 14 级 Biquad（10 段 ISO 倍频程 `31Hz..16kHz` `0.1dB` 精度 EQ + `28Hz` 防驻波高通 + `85Hz` 低音炮重击 + `6.5kHz` 高音空气架 + 人声对白清晰度 + 电子管偶次谐波温暖度 + 夜间智能动态稳音 DRC + M/S 声场扩展 + 软限幅）实时处理；进程内置 **`127.0.0.1:18960`** AI 实时声学监控（10 段实时频谱 `dBFS` / RMS / 峰值 / 限幅量 / AI 声学诊断）与增量调音 HTTP API + `node diy/ai-ctl.mjs` CLI，修改实时联动 GUI。
  4. **零重音零卡顿双端同步与自动声学校准 (`local_sync.rs` + `pc_audio.rs` + `auto_calibrate.rs`)**：严禁静音被抓应用会话（否则进程环回抓出全 0）；单进程静音保活判定 ≥160ms 防误插零；`local_sync` 使用 80ms WASAPI 硬件缓冲 + ±55ms 稳态防抖死区 + 线性平滑微重采样/12ms 交叉淡入淡出（彻底根治本机同步播放偶发微卡顿），支持 `0..=2000ms` 动态延迟对齐与 5 秒拾音麦克风 Chirp 自动校准。
  5. **分音箱独立控制与四档弱网音质 (`speaker_channels.rs` + `stream_quality.rs`)**：支持多台 AirPlay 音箱独立音量/静音，以及 Q95K 5 组发声单元（左前/中置/右前/115Hz 无线低音炮/反相无线后环绕）独立增益、单独静音与单音箱定位试音；无线流支持 `lossless` (~950kbps 16-bit 真无损) / `high` (-30%) / `balanced_wifi` (-50%) / `weak_wifi` (-65%) 四档弱网包体积压缩且不影响本机 16-bit 无损回放。
- **门禁与构建**：`node diy/check.mjs --doc`、`npm --prefix diy/admin-ui run audit`、`npm --prefix diy/admin-ui run build`、`cargo test -p airsend-diy`、`cargo build --release -p conexion-airplay`。
