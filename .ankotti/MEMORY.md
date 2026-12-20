# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无线音频推流工具（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirTunes/366.0`, AirPlay 2 瞬态配对, 无损 16-bit/44.1kHz ALAC)，近距离无遮挡 Wi-Fi 6 局域网。
- **DIY 四大能力（全在 `diy/`）**：
  1. `flexible-audio-routing`：`HotSwitchCapture` 支持「整机全部声音 / 指定单或多个软件实时混音 / 整机排除指定打扰软件」在播放中零断连无缝热切换，按 `exe` 名匹配防软件升级失效。
  2. `ultra-low-latency-lan`：新增 `UltraLow` 微缓冲（本地 8ms 预热 / 32ms 上限）+ 解锁 `30ms~3000ms`（10ms 步进，默认 `80ms`）+ 0 秒冷却即改即生效。
  3. `tcl-soundbar-direct-control`：修复第三方 AirPlay 2 回音壁 gPTP 时钟协商与 Windows 1ms 多媒体时钟（抖动降至 0.001ms）、推流前自动从 `networkStandby` 唤醒 Q95K，并内置局域网 `8080` StreamSDK 全功能硬件直控台（开机/待机、0~100 LED 真音量同步、硬件静音、高低音 Bass/Treble DSP、等响度、机身屏幕亮度）。
  4. `zh-cn-ui-and-tray`：默认原生简体中文（中/英/西切换）+ 播放栏与系统托盘一键切音源及开关回音壁。
- **构建环境**：本机 `D:\BuildEnv\cargo\bin` + `D:\BuildEnv\VS2022BuildTools` + `Node v26`；门禁 `node diy/check.mjs`。
