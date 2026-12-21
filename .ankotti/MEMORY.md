# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无损无线音频推流与回音壁直控桌面端（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirPlay;2.7.1` / `AirTunes/366.0`，控制端口 `8080` StreamUnlimited StreamSDK)，近距离无遮挡 Wi-Fi 6 局域网。
- **核心能力与关键修复**：
  1. `airplay2-ptp-rtcp-fix`：修复 `vendor/airplay2-rs` 三处致命协议缺陷——`PT=87` RTCP 长度头 `0x0006` + 64-bit BE 纳秒时钟、`PT=84` 锚点同步、PTP `SETPEERS` 及移除 `RECORD` 后裸发 `FLUSH(0,0)` 静音 bug。
  2. `flexible-audio-routing`：`HotSwitchCapture` 支持整机全部声音 / 只播选中软件（如 `QQMusic.exe`）/ 排除微信等提示音在播放途中不断连切换；进程扫描拆至独立后台线程 `diy-proc-scanner`，单应用抓音采用 WASAPI 硬件事件直驱 + MMCSS `Pro Audio` 且不在 `DATA_DISCONTINUITY` 清缓冲，彻底消除周期性卡顿。
  3. `tcl-soundbar-direct-control` & **统一单音量条**：连上 StreamSDK 回音壁时自动将 AirPlay 软件增益锁定为 `100%`（`0 dB` 无损满幅），界面只保留一条 `8080` 直控机身屏幕 `0–100` 真实物理音量条，杜绝双音量条叠加衰减导致无声。
  4. `ankotti-admin-ui-console`：采用 `@ankotti/admin-ui@9.14.1` 单屏双栏极简无边框界面（左：选回音壁 + 播什么声音；右：回音壁遥控器），上游 `ui/` 零修改。
- **门禁与构建**：`node diy/check.mjs --doc`、`npm --prefix diy/admin-ui run audit`、`npm --prefix diy/admin-ui run build`、`cargo build --release -p conexion-airplay`。
- **2026-12-21 补充**：① 本地缓冲铁律 `resume_ms <= refill_ms`（反之流卡死、回音壁无声，`latency.rs` 有单测）；② Q95K 把 AirPlay 音量 0..1 映射到 0..`player:maxVolume`(55)，连接时由 `before_connect_receiver` 按机身音量（默认 25、上限 60）换算 AirPlay 音量，禁止再发 1.0；③ 谁来响：只回音壁 / 电脑+回音壁同步（`local_sync.rs` 本机延迟回放 + `session_mute.rs` 按应用会话静音，`diy-muted-sessions.txt` 防崩溃遗留）/ 只电脑（断开）。
