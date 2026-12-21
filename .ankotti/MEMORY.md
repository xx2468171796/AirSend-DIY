# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无损无线音频推流与回音壁直控桌面端（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirPlay;2.7.1` / `AirTunes/366.0`，控制端口 `8080` StreamUnlimited StreamSDK)；本机默认 `eConsole` 为 `FxSound Speakers`，物理声卡端点为 `Headphones (QCC3095-HIFI Audio)`，物理麦克风为 `麦克风 (XIBERIA K06S Wireless)`。
- **核心能力与关键踩坑铁律**：
  1. **AirPlay 2 零断音协议栈**：`PT=84` 发送线程实时 NTP 打戳与去重；Q95K 9.1.4 无线后环绕物理底线 ~220ms，`SETUP latencyMax = max(2500ms, latency_ms + 1000ms)`（2000ms 档自动分配 3000ms 环形缓冲防溢出），由 `PT=84` 支持 `250 / 320(默认) / 450 / 600 / 1200 / 2000 ms` 全量程缓冲调节。
  2. **回音壁实时音量控制**：推流期间调节回音壁音量**必须同时发送 AirPlay RTSP `SET_PARAMETER volume`（`set_stream_volume(..., streaming=true)`）与 `8080` `player:volume` + `settings:/mediaPlayer/volume`**，并在滑块拖动过程中按 100ms 节流实时下发；当目标音量超过历史 `player:maxVolume`（如 55）时自动抬升上限，默认 `20%` 记忆、`60%` 安全保护（可开关解锁 `100%`）。
  3. **64 位实时母带调音引擎 (`dsp_eq.rs`)**：**Q95K 的 `8080` `ui:/settings/audio/tone` 与 `eq` 在固件中为 `disabled: true` 空节点**！所有调音统一由本机 44.1kHz 64-bit Biquad（5 段参量 EQ + 90Hz 低音炮重击增益 + 6.5kHz 高音通透架 + M/S 50%–200% 立体声场扩展 + 等响度 + 软限幅防破音）实时处理，同时作用于回音壁流与本机同步回放流。
  4. **零重音双端同步与自动声学校准 (`local_sync.rs` + `pc_audio.rs` + `auto_calibrate.rs`)**：严禁静音被抓应用会话（否则进程环回抓出全 0）；在 `Sync` 模式下仅静音物理端点上的 `FxSound.exe` 桥接会话以阻断未延迟直通声，由 `local_sync` 将经过同一套 EQ 调音的音频按 `sync_delay_ms`（`0..=2000ms` 全量程，`AtomicU32` 0ms 动态调整，默认 `225ms` 并随 AirPlay 延迟档位自动联动，内部 3000ms 环形队列）渲染到物理声卡；内置 100ms 线性调频扫频脉冲 + 匹配滤波互相关**一键麦克风自动声学校准**（5 秒拾音窗口覆盖 2000ms 大缓冲）与木鱼同步节拍器。
- **门禁与构建**：`node diy/check.mjs --doc`、`npm --prefix diy/admin-ui run audit`、`npm --prefix diy/admin-ui run build`、`cargo test -p airsend-diy`、`cargo build --release -p conexion-airplay`。
