# AirSend-DIY 定制规范与上游同步手册

本仓库严格遵循 `upstream-fork` 标准维护，确保上游 [Pabldi08/AirSend](https://github.com/Pabldi08/AirSend) 发布任意新版本后，15 分钟内即可无痛合并升级且不丢功能。

## 1. 分支与目录约定

- **`main` 分支**：100% 纯净官方上游源码，只快进同步 `upstream/main`，严禁直接提交任何本地改动。
- **`diy` 分支**：公司定制主线（Gitea 默认开发线）。
- **`diy/` 分层目录**：
  - `diy/rust/`：独立 Cargo crate (`airsend-diy`)，承载自由音源热切换、多进程 WASAPI 混音、内网 30~80ms 极速微缓冲、故障隔离守卫与独立 Tauri Plugin。
  - `diy/ui/`：简体中文词典、多软件勾选/整机/排除模式路由面板、低延迟快捷档位与回音壁展示增强。
  - `diy/registry.json` & `diy/check.mjs`：所有上游接入点的单一事实来源与自动门禁。

## 2. 自动生成变更注册表

> 下表由 `node diy/check.mjs --doc` 从 `diy/registry.json` 自动生成，请勿手改标记区间。

<!-- DIY-CHANGES:START -->
### 特性清单 (`FEATURES`)

| 特性 ID | 功能说明 | 实现模块 | 退役条件 (`RetireWhen`) |
|---|---|---|---|
| `airplay2-ptp-rtcp-fix` | AirPlay 2 实时音频流 PT=87 (64-bit 纳秒 gPTP 同步头 0x0006)、PT=84 锚点同步、SETPEERS 与移除 RECORD 后误发 FLUSH 的发声修复 | `vendor/airplay2-rs/crates/airplay-audio/src/rtp.rs`, `vendor/airplay2-rs/crates/airplay-audio/src/streamer.rs`, `vendor/airplay2-rs/crates/airplay-client/src/connection.rs` | 上游 airplay2-rs 修复 PT=87 64 位纳秒时间戳/RTCP 长度头与 RECORD 后误发 FLUSH 导致 AirTunes 366.0 静音的问题时退役 |
| `flexible-audio-routing` | 全自由音源路由与播放中零断连热切换（整机 / 多应用混音 / 排除打扰应用） | `diy/rust/src/settings.rs`, `diy/rust/src/win_loopback.rs`, `diy/rust/src/multi_capture.rs`, `diy/admin-ui/src/App.tsx` | 上游原生支持播放途中不断流热切换多选应用混音、排除黑名单应用及按可执行文件名跨版本匹配时退役 |
| `ultra-low-latency-lan` | 近距离局域网极速超低延迟引擎（24ms 本地微缓冲 + 30~3000ms 10ms 步进 + 0 秒冷却） | `diy/rust/src/latency.rs`, `diy/rust/src/hooks.rs` | 上游解锁 <100ms 细粒度步进、默认启用超低延迟本地缓冲并允许关闭 10 秒冷却锁时退役 |
| `tcl-soundbar-direct-control` | TCL Q95K 回音壁局域网 8080 StreamSDK 硬件直控 + 5 段实时 Biquad 数字均衡器与 8 种全能调音模式 | `diy/rust/src/soundbar_control.rs`, `diy/rust/src/dsp_eq.rs`, `diy/rust/src/guard.rs`, `diy/admin-ui/src/SoundbarPage.tsx`, `diy/admin-ui/src/SoundbarEqSection.tsx` | 上游原生为第三方 AirPlay 2 回音壁启用实时均衡器并支持 StreamSDK 硬件直控时退役 |
| `ankotti-admin-ui-console` | 基于 @ankotti/admin-ui 9.14.1 的多标签页无边框桌面控制台（无线推流总控、回音壁遥控与调音台、音源路由与单独软件播放、运行诊断） | `diy/admin-ui/src/App.tsx`, `diy/admin-ui/src/SpeakersPage.tsx`, `diy/admin-ui/src/SoundbarPage.tsx`, `diy/admin-ui/src/AudioRoutingPage.tsx`, `diy/admin-ui/src/DiagnosticsPage.tsx`, `diy/admin-ui/src/WindowControls.tsx`, `diy/rust/src/tauri_host.rs` | 长期保留作为安科帝生态标准桌面端控制台界面 |
| `pc-soundbar-sync` | 电脑与回音壁零重音毫秒级同步回放、一键麦克风扫频互相关声学自动校准与双端主音量实时直控 | `diy/rust/src/auto_calibrate.rs`, `diy/rust/src/local_sync.rs`, `diy/rust/src/pc_audio.rs`, `diy/rust/src/multi_capture.rs`, `diy/admin-ui/src/DualVolumeMasterPanel.tsx`, `diy/admin-ui/src/SoundbarVolumeSection.tsx` | 上游原生支持本机与 AirPlay 接收端声学自动校准同步回放时退役 |

### 上游单行接入点 (`HOOK_POINTS`)

| 上游文件 | 定位锚点 | 单行 Hook | 所属特性 | 用途 |
|---|---|---|---|---|
| `crates/audio-capture/src/lib.rs` | `pub use queue::` | `capture_channel` | `flexible-audio-routing` | 公开 capture_channel 供 HotSwitchCapture 建立恒定零断连输出队列 |
| `crates/airplay-core/src/streaming.rs` | `pub fn validate_latency_ms` | `airsend_diy::hooks::validate_latency` | `ultra-low-latency-lan` | 解锁运行时 30ms~3000ms (10ms 步进) 低延迟校验，保持上游离线单测原样通过 |
| `crates/airplay-core/src/streaming.rs` | `fn latency_frames` | `airsend_diy::hooks::latency_frames` | `ultra-low-latency-lan` | 按超低延迟区间映射 AirPlay min/max 采样帧数 |
| `crates/airplay-core/src/streaming.rs` | `pub fn options(self)` | `airsend_diy::hooks::local_buffer_options` | `ultra-low-latency-lan` | 注入 UltraLow 24ms 预热 / 64ms 上限的本地零积压缓冲策略 |
| `crates/airplay-core/src/streaming.rs` | `pub fn input_capacity(self)` | `airsend_diy::hooks::local_input_capacity` | `ultra-low-latency-lan` | 将本地输入帧队列收缩至 4 块 (~32ms) 防积压 |
| `crates/airplay-core/src/streaming.rs` | `fn receiver_timing(` | `airsend_diy::hooks::select_timing_protocol` | `tcl-soundbar-direct-control` | 为支持 PTP 的第三方 AirPlay 2 回音壁（如 TCL Q95K）启用原生 gPTP 时钟 |
| `crates/airplay-core/src/streaming.rs` | `open_live_stream: conectando + pairing` | `airsend_diy::hooks::before_connect_receiver` | `tcl-soundbar-direct-control` | 推流前通过 8080 StreamSDK 接口自动唤醒处于 networkStandby 待机的回音壁并限制安全开机音量 |
| `crates/airplay-core/src/streaming.rs` | `connection establecida — setup() RTP` | `airsend_diy::hooks::recommended_render_delay_ms` | `tcl-soundbar-direct-control` | 注入匹配回音壁硬件管线保留区的 render_delay_ms |
| `crates/airsend-engine/src/lib.rs` | `fn latency_cooldown_remaining` | `airsend_diy::hooks::cooldown_override` | `ultra-low-latency-lan` | 移除运行时 10 秒延迟修改冷却锁，支持即改即生效 |
| `crates/airsend-engine/src/lib.rs` | `fn start_capture(` | `airsend_diy::hooks::start_diy_capture` | `flexible-audio-routing` | 接管音频源捕获为 HotSwitchCapture，支持整机/多软件混音/黑名单排除在播放途中无缝热切换 |
| `crates/airsend-engine/src/lib.rs` | `pub fn get_experimental_local_buffer` | `airsend_diy::hooks::default_low_latency_buffer` | `ultra-low-latency-lan` | 未显式设置时默认开启低延迟本地缓冲，避免默认 1000ms 本地预缓冲 |
| `crates/airsend-engine/src/lib.rs` | `pub fn get_latency(` | `airsend_diy::hooks::resolve_saved_latency` | `ultra-low-latency-lan` | 默认使用 80ms 内网超低延迟档并支持读取 <100ms 的持久化延迟值 |
| `crates/airsend-engine/src/lib.rs` | `pub fn get_receiver_preferences(` | `airsend_diy::hooks::default_receiver_latency` | `ultra-low-latency-lan` | 新连接回音壁（如 TCL Q95K）首次默认套用 80ms 低延迟而非 3000ms |
| `crates/airsend-engine/src/preferences.rs` | `pub fn from_stored(` | `airsend_diy::hooks::normalize_stored_latency` | `ultra-low-latency-lan` | 允许读取持久化的 30~90ms 超低延迟设置而不被强制抬升到 100ms |
| `src-tauri/src/lib.rs` | `fn tray_labels(` | `airsend_diy::hooks::tray_labels` | `ankotti-admin-ui-console` | 为系统托盘提供简体中文标签 |
| `src-tauri/src/lib.rs` | `fn open_latest_release(` | `airsend_diy::hooks::dispatch_ipc` | `flexible-audio-routing` | 统一 DIY 前端命令网关 diy_dispatch |
| `src-tauri/src/lib.rs` | `open_latest_release,` | `diy_dispatch,` | `flexible-audio-routing` | 注册 diy_dispatch 到 Tauri invoke_handler |
| `src-tauri/src/lib.rs` | `app.manage(tray_items);` | `airsend_diy::tauri_host::install` | `ankotti-admin-ui-console` | 激活 DIY 运行时模式并注入托盘快捷切音源与回音壁直控菜单 |
| `src-tauri/src/lib.rs` | `pub fn run()` | `airsend_diy::hooks::maybe_run_watchdog_cli` | `pc-soundbar-sync` | 跨进程无窗口音频防静音看门狗入口，确保崩溃或强杀进程后 1ms 自动恢复 FxSound 与本机声卡发声 |
| `src-tauri/src/lib.rs` | `airsend_engine::disconnect_device` | `airsend_diy::hooks::on_app_exit` | `pc-soundbar-sync` | 托盘退出前同步解除所有本机声卡与虚拟调音器静音状态 |

### 其他构建与配置改动 (`OTHER_CHANGES`)

| 上游文件 | 改动内容 | 原因 | 冲突恢复方式 |
|---|---|---|---|
| `.gitignore` | 忽略本地导出的 /release/ 可执行文件目录与 diy/admin-ui/dist 构建产物 | 防止将本地构建产物提交进 Git 仓库 | 在 .gitignore 中保留 /release/ 与 diy/admin-ui/dist |
| `Cargo.lock` | 记录工作区成员 airsend-diy 依赖锁条目 | Cargo workspace 新增 diy/rust 后自动写入本地成员包信息 | 合并上游后运行 cargo check 自动重新解析即可 |
| `Cargo.toml` | 在 workspace.members 中加入 "diy/rust" | 将独立分层包 airsend-diy 纳入 Cargo 工作区统一编译与测试 | 合并上游冲突时保留 members 末尾的 "diy/rust" |
| `crates/airplay-core/Cargo.toml` | dependencies 末尾增加 airsend-diy = { path = "../../diy/rust" } | 供 streaming.rs 单行延迟策略 Hook 调用 | 在 [dependencies] 末尾补回该行 |
| `crates/airsend-engine/Cargo.toml` | dependencies 末尾增加 airsend-diy = { path = "../../diy/rust" } | 供 start_capture 与冷却/默认延迟单行 Hook 调用 | 在 [dependencies] 末尾补回该行 |
| `src-tauri/Cargo.toml` | dependencies 末尾增加 airsend-diy = { path = "../diy/rust", features = ["tauri-host"] } | 挂载 diy_dispatch 网关与托盘快捷切音源菜单 | 在 [dependencies] 末尾补回该行 |
| `src-tauri/tauri.conf.json` | 将 frontendDist 与 dev/build 命令指向 ../diy/admin-ui，并开启 decorations: false 无边框窗口 | 彻底零改动保留上游 ui/ 目录，同时启用 @ankotti/admin-ui 9.14.1 无边框桌面控制台 | 恢复 build 指向 ../diy/admin-ui 及 windows[0].decorations = false |
| `src-tauri/capabilities/default.json` | 授权 core:window:allow-minimize / toggle-maximize / hide / start-dragging 等无边框窗口权限 | 供前端自定义无边框顶栏拖拽与最小化/最大化/隐藏到托盘按钮调用 | 在 permissions 数组中保留 core:window:allow-* 项 |
| `vendor/airplay2-rs/crates/airplay-audio/src/rtp.rs` | 修复 PT=87 (RTCP 长度 0x0006 + 64-bit BE 纳秒时钟 + cur_pos_rtp)、PT=84 (0x0007 + 锚点延迟) 及双端口重传响应 | 原版将 PTP 秒数左移 32 位导致时间戳偏到 30 天后且 RTCP 长度头非法，致使 TCL Q95K 丢弃全部音频包静音 | 保留 prepare_ptp_sync、prepare_sync_anchored 与 handle_retransmit 数据端口重传逻辑 |
| `vendor/airplay2-rs/crates/airplay-audio/src/streamer.rs` | 按 render_delay_ns / latency_min 计算延迟采样帧数并锚定当前时钟发送 PT=87 / PT=84 同步包 | 与 owntone / shairport-sync 标准对齐，确保 AirTunes/366.0 接收端准确锁定播放时间轴 | 保留 run_streamer 中 latency_samples 计算与 send_ptp_sync / send_sync_anchored 调用 |
| `vendor/airplay2-rs/crates/airplay-client/src/connection.rs` | 启用 PTP SETPEERS (/peer-list-changed)、设置 NTP 非零 SSRC，并移除 RECORD 之后误发的无重握手 FLUSH | AirPlay 2.7.1 在 RECORD 后收到 FLUSH(seq=0,rtptime=0) 会将会话切回暂停冲刷态导致无声 | 保留 setup() 中的 SETPEERS 调用并确保 start_live_with_senders 不在 RECORD 后裸发 FLUSH |
| `docs/HANDOFF.md` | 补充多 AI 交接说明文档 | 记录当前架构、构建验证命令、已知坑点与待办事项 | 保留 docs/HANDOFF.md |
<!-- DIY-CHANGES:END -->

## 3. 跟进官方上游升级流程

1. 先阅读上游 Release Notes，对照上表 `RetireWhen` 判断是否有特性已被上游原生覆盖。
2. 更新纯净上游分支：`git checkout main && git pull --ff-only upstream main`。
3. 合并进定制线：`git checkout diy && git merge main`（冲突只可能出现在上表登记的单行 `DIY hook` 或配置文件末尾，按恢复说明解决）。
4. 运行自检与全量回归测试：
   ```powershell
   node diy/check.mjs --doc
   npm --prefix ui test
   npm --prefix ui run build
   cargo test --workspace
   ```
5. 真机连接局域网 AirPlay 2 回音壁（如 `TCL Q95K-4953`）验证音频热切换与低延迟输出，提交中文合并记录。
