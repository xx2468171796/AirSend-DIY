# Code Map Overview

- [docs/architecture.md](../../docs/architecture.md)：系统分级、分层边界、热切换与超低延迟设计。
- [DIY.md](../../DIY.md)：上游改动注册表与官方版本合并升级流程（由 `node diy/check.mjs --doc` 生成变更表）。
- `diy/rust/src/`：`airsend-diy` Rust 核心包（`settings.rs` 路由模型、`multi_capture.rs` 多进程 WASAPI 混音与热切换、`latency.rs` 极速低延迟策略、`guard.rs` 故障隔离、`hooks.rs` 单行接入 API）。
- `diy/ui/`：前端简体中文 (`zh_cn.ts`)、自由音源路由与快捷延迟档位面板 (`routing_panel.ts`)、入口挂载 (`enhance.ts`)。
- `crates/airplay-core` & `crates/airsend-engine` & `src-tauri`：上游 AirPlay 2 发现、配对、ALAC/RTP 推流与 Tauri 托盘宿主（仅含已注册单行 `DIY hook`）。
