# Code Map Overview

- [docs/architecture.md](../../docs/architecture.md)：系统架构、AirPlay 2 `PT=87` gPTP 纳秒同步修复、热切换音源与 StreamSDK 8080 直控设计。
- [DIY.md](../../DIY.md)：上游改动注册表与官方版本合并升级流程（由 `node diy/check.mjs --doc` 自动生成变更表）。
- `diy/admin-ui/src/`：基于 `@ankotti/admin-ui@9.14.1` 的无边框桌面端前端（`App.tsx` 外壳与命令面板、`useAirSendState.ts` 实时状态协调、`SpeakersPage.tsx` T03 音箱推流台、`SoundbarPage.tsx` T08 回音壁硬件直控、`AudioRoutingPage.tsx` T08 应用级音源分流与低延迟、`DiagnosticsPage.tsx` T06 诊断与时间线、`WindowControls.tsx` 无边框窗口控制）。
- `diy/rust/src/`：`airsend-diy` Rust 核心包（`settings.rs` 路由配置、`win_loopback.rs` / `multi_capture.rs` 多进程 WASAPI 混音与热切换、`latency.rs` 极速低延迟策略、`soundbar_control.rs` StreamSDK 8080 控制器、`tauri_host.rs` 托盘控制、`hooks.rs` 单行接入网关）。
- `vendor/airplay2-rs/crates/`：AirPlay 2 协议栈（含已注册在 `diy/registry.json` 的 `rtp.rs` / `streamer.rs` / `connection.rs` 实时流同步修复）。
