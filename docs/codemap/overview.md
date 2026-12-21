# Code Map Overview

- [docs/architecture.md](../../docs/architecture.md)：系统架构、AirPlay 2 实时流同步修复、零卡顿事件驱动应用抓音与 StreamSDK 8080 直控设计。
- [DIY.md](../../DIY.md)：上游改动注册表与官方版本合并升级流程（由 `node diy/check.mjs --doc` 自动生成变更表）。
- `diy/admin-ui/src/`：基于 `@ankotti/admin-ui@9.14.1` 的 4 页 `AdminShell` 无边框桌面控制台：
  - `App.tsx` / `useAirSendState.ts` / `airSendHelpers.ts`：多标签页工作台、命令面板快捷键、状态同步与音量反向分贝映射。
  - `SpeakersPage.tsx` / `DualVolumeMasterPanel.tsx` / `SpeakerDialogs.tsx`：无线推流首页、双端同时播放开关、回音壁+电脑双主音量滑块、音源与调音快捷切换。
  - `SoundbarPage.tsx` / `SoundbarVolumeSection.tsx` / `SoundbarEqSection.tsx`：回音壁遥控器、60%/100% 音量上限切换、8 大调音模式、5 段实时 Biquad 数字均衡器与 Q95K 硬件 DSP 精调。
  - `AudioRoutingPage.tsx` / `AudioAppsPanel.tsx`：WASAPI 音源分流、「单独只播它」一键单软件独播、物理声卡端点选择与 Q95K 校准低延迟档位。
  - `DiagnosticsPage.tsx` / `WindowControls.tsx`：实时链路统计快照、JSON 导出、操作时间线与无边框窗口控制。
- `diy/rust/src/`：`airsend-diy` Rust 核心包（每个文件 ≤ 500 行、函数 ≤ 80 行）：
  - `pc_audio.rs`：Windows 物理输出端点 `IAudioEndpointVolume` 实时音量与静音控制器（避免静音 `FxSound` 虚拟端点或应用会话）。
  - `dsp_eq.rs`：44.1kHz 5 段立体声 Biquad 实时数字均衡器、前置防削波增益与 8 套软硬联动调音预设。
  - `win_scanner.rs` / `win_loopback.rs` / `multi_capture.rs`：独立进程扫描 + MMCSS 事件驱动应用级抓音 + 播放中零重启双端同播/EQ 热更新。
  - `soundbar_control.rs` / `latency.rs` / `settings.rs` / `hooks.rs` / `tauri_host.rs`：StreamSDK 8080 直控、20% 记忆音量保护、Q95K 环形缓冲余量策略与 IPC 网关。
- `vendor/airplay2-rs/crates/`：AirPlay 2 协议栈（含已注册在 `diy/registry.json` 的 `rtp.rs` / `streamer.rs` / `connection.rs` 实时流同步修复）。
