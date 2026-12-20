# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无损无线音频推流与回音壁直控桌面端（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirPlay;2.7.1` / `AirTunes/366.0`，控制端口 `8080` StreamUnlimited StreamSDK)，近距离无遮挡 Wi-Fi 6 局域网。
- **核心能力与关键修复**：
  1. `airplay2-ptp-rtcp-fix`：修复 `vendor/airplay2-rs` 三处致命协议缺陷——① `PT=87` (`0xD7`) 改为标准 RTCP 长度头 `[0x00, 0x06]` + 64-bit BE 无符号纳秒时钟 + `cur_pos_rtp = rtp_ts - latency_samples`（消除秒数左移 32 位导致时间戳偏到 30 天后的无声 bug）；② `PT=84` (`0xD4`) `[0x00, 0x07]` 锚点同步与双端口重传；③ 启用 PTP `SETPEERS` 并移除 `RECORD` 后裸发 `FLUSH(0,0)` 导致回音壁切回冲刷静音态的 bug。
  2. `ankotti-admin-ui-console`：采用 `@ankotti/admin-ui@9.14.1`（React 19 + T03/T08/T06 模板）重写 `diy/admin-ui/` 无边框（`decorations: false`）桌面控制台，上游 `ui/` 目录零改动保留。
  3. `flexible-audio-routing`：`HotSwitchCapture` 支持整机全部声音 / 指定多软件混音（如 `QQMusic.exe`）/ 排除打扰软件（如 `WeChat.exe`）播放中零断连热切换。
  4. `tcl-soundbar-direct-control` & `ultra-low-latency-lan`：`8080` StreamSDK 毫秒级直控（唤醒/待机、0-100 物理音量与防炸音上限、高低音 DSP、LED 屏显亮度）+ 24ms 本地微缓冲与 30~3000ms（默认 80ms、0 秒冷却）超低延迟。
- **门禁与构建**：`node diy/check.mjs --doc`、`npm --prefix diy/admin-ui run audit`、`npm --prefix diy/admin-ui run build`、`cargo build --release -p conexion-airplay`。
