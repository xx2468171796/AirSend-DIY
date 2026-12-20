# AirSend-DIY 架构设计文档

## 1. 规模与选型

- **项目档位**：`small`（单机桌面托盘常驻工具，无远端数据库与多租户服务端）。
- **核心目标**：在近距离高品质局域网（如几米无遮挡 Wi-Fi 6 环境）下，把 Windows 电脑音频以 **超低延迟（30ms ~ 100ms 级）**、**16-bit/44.1kHz ALAC 真无损** 实时无线投送到 TCL Q95K 等 AirPlay 2 回音壁，并支持 **单软件（如 QQ 音乐）/ 多软件混音 / 整机全部声音 / 整机排除特定打扰软件** 在播放途中 **零断连无缝热切换**。
- **技术栈与偏离说明**：
  - 采用上游原生架构 **Rust (`x86_64-pc-windows-msvc`) + Tauri 2 + TypeScript / Vite**（对应 `project-design` 中「需要托盘常驻 + 富交互的桌面端：Tauri 2」）。
  - 遵循 `upstream-fork` 规范：`main` 分支 100% 保持上游 [Pabldi08/AirSend](https://github.com/Pabldi08/AirSend) 官方原貌；`diy` 分支承载全部定制能力，核心实现集中于根目录 `diy/` 分层包，上游文件仅植入单行 `DIY hook`。
- **基础设施**：纯本地局域网 mDNS + RTSP/RTP (AirPlay 2 Transient Pairing) 直连回音壁，本地配置存于 `%APPDATA%/com.airsend.app/settings.json` 与 `diy-routing.json`，无需 PostgreSQL / Redis / 对象存储。

## 2. 模块与所有权

| 模块路径 | 职责与所有权 | 不负责什么 | 对外入口 |
|---|---|---|---|
| `diy/rust` (`airsend-diy` crate) | DIY 全部后端能力：自由音源路由配置、多进程 WASAPI Loopback 混音与热切换捕获器、30ms 级内网超低延迟策略与无冷却校验、异常隔离守卫 | 不接管 AirPlay 2 底层加密协议与 RTSP 状态机 | `airsend_diy::hooks::*` |
| `diy/ui` | 原生简体中文词典、自由音源切换面板（整机 / 多选应用 / 排除打扰应用）、低延迟快捷预设档、第三方回音壁型号展示增强 | 不重写上游设备发现列表与组播配对流程 | `diy/ui/enhance.ts` |
| `diy/registry.json` & `diy/check.mjs` | 维护所有上游单行接入点、构建配置变更、特性退役条件，并提供秒级回归门禁与 `DIY.md` 自动生成 | 不在运行时加载 | `node diy/check.mjs` |
| 上游 `crates/*` & `src-tauri` & `ui` | AirPlay 2 发现、Transient Pairing (`3939`)、ALAC 编码、RTP/NTP/PTP 发送、Tauri 窗口与托盘宿主 | 不存放任何多行 DIY 业务逻辑 | 上游既有 API |

## 3. 对象与行为

1. **`DiyRoutingConfig`（值对象 + 持久化策略，`diy/rust/src/settings.rs`）**：
   - 维护音源模式 `RoutingMode`：
     - `SystemAll`：捕获当前选定（或系统默认）输出端点的整机全部声音。
     - `SelectedApps`：仅捕获白名单中的一个或多个应用（如同时勾选 `QQMusic.exe` + `msedge.exe`），其余软件（微信提示音等）完全隔离。
     - `ExcludeApps`：捕获整机声音，但排除黑名单软件（基于进程树排除或反向抵消）。
   - 应用匹配规则以 **可执行文件名小写（如 `qqmusic.exe`）** 为主键、完整路径为辅，解决上游按死路径保存导致软件自动升级后捕获失效的缺陷。
2. **`HotSwitchCapture`（有状态并发实体，`diy/rust/src/multi_capture.rs`）**：
   - 实现上游 `audio_capture::Capture` trait，对外暴露一条恒定不断开的 `CaptureReceiver`（每帧 352 采样点 ≈ 8ms）。
   - 当用户在播放途中切换「仅 QQ 音乐 → 加选浏览器 → 整机全部声音」时，通过 `watch` 通道通知内部调度线程平滑重建底层 WASAPI 句柄，**上游 `ActiveStream` 与回音壁 RTSP 连接无需断开重握手**，实现 0 毫秒会话保活热切换。
3. **`UltraLowLatencyPolicy`（纯策略，`diy/rust/src/latency.rs`）**：
   - 将上游锁死的 `100ms..=3000ms`（50ms 步进，默认 3000ms + 本地 1000ms 缓冲 + 10 秒冷却锁）扩展为：
     - 协商延迟范围 `30ms..=3000ms`（10ms 步进），**默认 `80ms`**；
     - 默认启用 `UltraLow` 本地微缓冲（`startup_ms = 8ms`、`buffer_ms = 32ms`、`max_age = 48ms`、输入队列 `4` 块），消除原版默认本地多攒 1~2 秒音频的隐性延迟；
     - 冷却时间默认设为 `0ms`，调整滑块点确认即刻生效。

## 4. 依赖与契约

- 允许的依赖方向：
  - 上游 `crates/airplay-core`、`crates/airsend-engine`、`src-tauri` → 仅单向依赖 `airsend_diy::hooks`；
  - `diy/rust/src/hooks.rs` → 依赖 `diy/rust/src/{multi_capture, latency, settings, guard}` 及 `audio-capture` 基础类型；
  - `ui/src/main.ts` → 末尾单行导入 `../../diy/ui/enhance`；
  - **严禁** `diy/rust/src/settings.rs` 或 `latency.rs` 反向依赖 Tauri UI。
- 异常隔离契约（`diy/rust/src/guard.rs`）：
  - 每个 `hooks::*` 函数均由 `catch_unwind` + `Result` 守卫包裹，若 DIY 逻辑异常，每个 `(hook, error)` 仅记录一次告警并自动回退到上游默认整机捕获或安全延迟参数，绝不中断主推流。

## 5. 权限

- **无登录 / 无 RBAC 需求理由**：本项目为个人电脑本地运行的局域网音频推流桌面小工具，无账号体系、无云端 API、无多角色数据隔离需求；局域网 AirPlay 2 连接采用苹果标准免 PIN 瞬态配对（`acl=0`）。

## 6. 核心用例与失败恢复

1. **只投 QQ 音乐并低延迟切歌**：打开软件 → 自动发现 `TCL Q95K-4953` (`192.168.5.109:7000`) → 音源选「指定应用」勾选 `QQMusic.exe` → 延迟默认 `80ms`（本地 `UltraLow` 微缓冲）→ 点击播放；切歌/暂停响应在 `~0.1s` 内，微信消息音不进入回音壁。
2. **播放途中随时加入其他软件或切整机声音**：回音壁正在播放音乐时，用户在界面或托盘一键切换到「整机全部声音」或加勾 `chrome.exe` → `HotSwitchCapture` 在后台热替换 WASAPI 输入源，回音壁不断连、立即输出新音源。
3. **目标软件关闭再重开**：若被选中的 `QQMusic.exe` 退出，捕获线程自动持续输出静音帧维持 AirPlay 会话不断线，并在每秒扫描到 `QQMusic.exe` 重新启动发声后自动挂载恢复。

## 7. 性能预算与验收门禁

- **性能预算**：
  - 本地采集→编码发送队列积压（`UltraLow` 模式）：≤ `32ms`（`queued_blocks ≤ 4`）；
  - 实时混音线程 CPU 占用（Release 构建，2~4 路进程混音）：< `1.5%`，音频线程全程注册 Windows MMCSS `Pro Audio` 关键优先级；
  - 单个源码文件 ≤ 500 行，单个函数 ≤ 80 行。
- **自动验证门禁（`.ankotti/project.json` -> `verify`）**：
  1. `node diy/check.mjs`：检查上游改动零逃逸、单行 Hook 锚点完整、文件行数门禁、上游契约完整；
  2. `npm --prefix ui test` & `npm --prefix ui run build`：前端类型检查、回归单测与打包；
  3. `cargo test`：Rust 核心缓冲策略、路由匹配、混音防削波与上游全部回归单测；
  4. 局域网实机探测：对 `192.168.5.109:7000` (`TCL Q95K-4953`) 完成 RTSP `/info` 与瞬态配对连通性校验。
