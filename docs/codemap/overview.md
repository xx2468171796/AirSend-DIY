# Code Map Overview

- [docs/architecture.md](../../docs/architecture.md)：系统架构、AirPlay 2 `PT=87` gPTP 纳秒同步修复、零卡顿事件驱动应用抓音与 StreamSDK 8080 直控设计。
- [DIY.md](../../DIY.md)：上游改动注册表与官方版本合并升级流程（由 `node diy/check.mjs --doc` 自动生成变更表）。
- `diy/admin-ui/src/`：基于 `@ankotti/admin-ui@9.14.1` 的极简无边框单屏控制台（`App.tsx` 左栏选回音壁与声音范围、`SoundbarRemoteCard.tsx` 右栏回音壁单一物理音量与高低音/灯光遥控器、`useAirSendState.ts` 状态同步与统一音量满幅保护、`WindowControls.tsx` 无边框窗口控制）。
- `diy/rust/src/`：`airsend-diy` Rust 核心包（`settings.rs` 路由配置、`win_scanner.rs` / `win_loopback.rs` 独立后台进程扫描 + MMCSS 事件驱动零卡顿应用抓音、`multi_capture.rs` 不断连热切换、`latency.rs` 极速低延迟策略、`soundbar_control.rs` StreamSDK 8080 控制器、`tauri_host.rs` 托盘控制、`hooks.rs` 单行接入网关）。
- `vendor/airplay2-rs/crates/`：AirPlay 2 协议栈（含已注册在 `diy/registry.json` 的 `rtp.rs` / `streamer.rs` / `connection.rs` 实时流同步修复）。
