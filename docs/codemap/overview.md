# Code Map Overview

- [docs/architecture.md](../../docs/architecture.md)：系统架构、AirPlay 2 实时流同步修复、零卡顿事件驱动应用抓音与 StreamSDK 8080 直控设计。
- [DIY.md](../../DIY.md)：上游改动注册表与官方版本合并升级流程（由 `node diy/check.mjs --doc` 自动生成变更表）。
- `diy/admin-ui/src/`：基于 `@ankotti/admin-ui@9.14.1` 的 4 页 `AdminShell` 无边框桌面控制台：
  - `App.tsx` / `useAirSendState.ts` / `airSendHelpers.ts`：多标签页工作台、100ms/60ms 拖动实时节流推流音量与 EQ 控制、命令面板快捷键。
  - `SpeakersPage.tsx` / `DualVolumeMasterPanel.tsx` / `SpeakerDialogs.tsx`：无线推流首页、双端同步播放总控、一键麦克风自动声学校准、同步节拍器与双端实时音量条。
  - `SoundbarPage.tsx` / `SoundbarVolumeSection.tsx` / `SoundbarEqSection.tsx`：回音壁遥控器、自动声学校准配置、8 大 64 位调音模式、90Hz 低音炮重击 / 6.5kHz 高音 / M/S 环绕声场宽度与 5 段参量均衡器。
  - `AudioRoutingPage.tsx` / `AudioAppsPanel.tsx` / `DiagnosticsPage.tsx` / `WindowControls.tsx`：WASAPI 音源分流、「单独只播它」一键独播、Q95K 低延迟档位与诊断时间线。
- `diy/rust/src/`：`airsend-diy` Rust 核心包（每个文件 ≤ 500 行、函数 ≤ 80 行）：
  - `auto_calibrate.rs`：100ms 线性 FM 扫频脉冲发生器 + 麦克风匹配滤波互相关声学延迟自动校准 + 硬件链路延迟模型与双端同步木鱼节拍器。
  - `local_sync.rs` / `pc_audio.rs`：`AtomicU32` 零重启可调延迟回放渲染器 + 物理声卡端点音量/静音与 `FxSound` 桥接会话隔离控制器。
  - `dsp_eq.rs`：44.1kHz 64-bit 7 级 Biquad（5 段参量 EQ + 低音炮/高音独立架 + M/S 立体声扩展 + 软膝限幅器）实时调音引擎，双端同源生效。
  - `win_scanner.rs` / `win_loopback.rs` / `multi_capture.rs` / `soundbar_control.rs` / `latency.rs` / `settings.rs` / `hooks.rs` / `tauri_host.rs`：进程抓音、不断连热切换、RTSP+8080 双链路音量保护与 IPC 网关。
- `vendor/airplay2-rs/crates/`：AirPlay 2 协议栈（含已注册在 `diy/registry.json` 的 `rtp.rs` / `streamer.rs` / `connection.rs` 实时流同步修复）。
