# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无损无线音频推流与回音壁直控桌面端（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirPlay;2.7.1` / `AirTunes/366.0`，控制端口 `8080` StreamUnlimited StreamSDK)，近距离无遮挡 Wi-Fi 6 局域网。
- **核心能力与关键修复**：
  1. `airplay2-ptp-rtcp-fix`：修复 `vendor/airplay2-rs` 三处致命协议缺陷——`PT=87` RTCP 长度头 `0x0006` + 64-bit BE 纳秒时钟、`PT=84` 锚点同步、PTP `SETPEERS` 及移除 `RECORD` 后裸发 `FLUSH(0,0)` 静音 bug。
  2. `flexible-audio-routing`：`HotSwitchCapture` 支持整机全部声音 / 只播选中软件（如 `QQMusic.exe`）/ 排除微信等提示音在播放途中不断连切换；进程扫描拆至独立后台线程 `diy-proc-scanner`，单应用抓音采用 WASAPI 硬件事件直驱 + MMCSS `Pro Audio` 且不在 `DATA_DISCONTINUITY` 清缓冲，彻底消除周期性卡顿。
  3. `tcl-soundbar-direct-control` & **统一单音量条**：连上 StreamSDK 回音壁时自动将 AirPlay 软件增益锁定为 `100%`（`0 dB` 无损满幅），界面只保留一条 `8080` 直控机身屏幕 `0–100` 真实物理音量条，杜绝双音量条叠加衰减导致无声。
  4. `ankotti-admin-ui-console`：采用 `@ankotti/admin-ui@9.14.1` 单屏双栏极简无边框界面（左：选回音壁 + 播什么声音；右：回音壁遥控器），上游 `ui/` 零修改。
- **门禁与构建**：`node diy/check.mjs --doc`、`npm --prefix diy/admin-ui run audit`、`npm --prefix diy/admin-ui run build`、`cargo build --release -p conexion-airplay`。
- **2026-12-21 补充**：① 本地缓冲铁律 `resume_ms <= refill_ms` 且 `startup_ms >= (sender_capacity + 3) * 8`（`latency.rs` 有单测）；② **Q95K 无线低音炮/后环绕硬件底线 ~220ms + 环形缓冲上限**：`< 200ms` 包因晚于无线环绕同步底线被全部丢弃无声，而 `latencyMax == render_delay`（如 200ms）会令接收端环形缓冲频繁溢出重同步暂停——现固定 `SETUP latencyMax >= 2000ms` 分配环形缓冲容量，由 `PT=84` 控制实际延迟（`250 / 320(默认) / 450 / 600 ms`）；③ **Q95K 音量反向分贝曲线与持久化记忆**：AirPlay 发送 `db = 20*log10(v)`，Q95K 按 `(30+db)/30 * 100` 映射机身音量（发 `0.45` 会跳到 `80%` 炸音！），现由 `airplay_scalar_for_hw_volume` 精确反算并将用户音量持久化记忆在 `diy-routing.json` `saved_hw_volume`（默认 `20`，上限 `60`）；④ 谁来响：只回音壁 / 电脑+回音壁同步 / 只电脑。
