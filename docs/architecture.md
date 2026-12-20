# AirSend-DIY 架构设计文档

## 1. 规模与选型

- **项目档位**：`small`（单机桌面托盘常驻工具，无远端数据库与多租户服务端）。
- **核心目标**：在近距离高品质局域网（几米无遮挡 Wi-Fi 6 环境）下，将 Windows 电脑音频以 **超低延迟（30ms ~ 100ms 级，默认 80ms）**、**16-bit/44.1kHz ALAC 真无损** 实时无线投送到 **TCL Q95K** 等 AirPlay 2 回音壁，同时提供 **应用级零断连音源热切换** 与 **回音壁局域网 8080 物理功放直控**。
- **技术栈**：
  - 后端宿主：**Rust (`x86_64-pc-windows-msvc`) + Tauri 2**（无边框窗口 `decorations: false` + 系统托盘常驻）。
  - 桌面控制台前端：**React 19 + `@ankotti/admin-ui@9.14.1` + TypeScript + Vite 6**（位于独立目录 `diy/admin-ui/`，严格遵循 T03 / T08 / T06 页面模板与色卡变量规范，上游 `ui/` 目录 100% 零修改）。
  - 分支架构：遵循 `upstream-fork` 规范，`main` 分支保持上游 [Pabldi08/AirSend](https://github.com/Pabldi08/AirSend) 官方原貌，`diy` 分支承载全部定制能力并由 `diy/registry.json` + `diy/check.mjs` 统一门禁校验。

## 2. 模块与所有权

| 模块路径 | 职责与所有权 | 不负责什么 | 对外入口 |
|---|---|---|---|
| `diy/rust` (`airsend-diy` crate) | DIY 后端核心：自由音源路由配置、多进程 WASAPI Loopback 混音与热切换捕获器、30~3000ms 超低延迟策略、TCL Q95K `8080` StreamSDK 硬件直控、托盘快捷菜单、异常隔离守卫 | 不存放前端界面代码 | `airsend_diy::hooks::*` / `tauri_host::install` |
| `diy/admin-ui` | `@ankotti/admin-ui@9.14.1` 无边框桌面控制台：无线音箱与推流（T03）、回音壁硬件直控（T08）、音源路由与超低延迟（T08）、运行诊断与日志（T06）、无边框顶栏拖拽与窗口控制 | 不直接发底层 UDP/RTSP 报文，统一经 Tauri IPC 调用 | `diy/admin-ui/dist` |
| `vendor/airplay2-rs` (已注册协议修复) | 修复 AirPlay 2 实时流 `PT=87` (64-bit 纳秒时钟 + `0x0006` RTCP 头)、`PT=84` 锚点同步、`SETPEERS` 及移除 `RECORD` 后裸发 `FLUSH` 静音缺陷 | 不掺杂应用层路由或 UI 业务 | `ap2rs_audio` / `ap2rs_client` |
| `diy/registry.json` & `diy/check.mjs` | 维护所有上游单行接入点、构建配置与协议修复登记、单文件 ≤ 500 行门禁及 `DIY.md` 自动生成 | 不在运行时加载 | `node diy/check.mjs` |

## 3. 核心对象与关键协议机制

1. **AirPlay 2 gPTP 实时音频时间轴锚定（`rtp.rs` / `streamer.rs` / `connection.rs`）**：
   - 针对 `AirPlay;2.7.1` / `AirTunes/366.0`（如 TCL Q95K StreamSDK）：
     - `PT=87` (`0xD7`, 28 字节) RTCP 长度头固定为 `0x0006`，字节 `8..16` 编码为与回音壁主时钟对齐的 **64 位大端无符号纳秒（`u64::to_be_bytes`）**，字节 `16..20` 为当前帧 `rtp_ts`，字节 `4..8` 为 `rtp_ts - latency_samples`（指示此刻应播放的采样位点）。
     - `setup()` 阶段向 `/peer-list-changed` 发送 `SETPEERS` 激活回音壁 BMCA 时钟跟踪，`RECORD` 启动流后不再裸发 `FLUSH(seq=0, rtptime=0)`，并在收到 `PT=85` 重传请求时同时向控制端口与数据端口补发帧。
2. **`HotSwitchCapture` 零断连音源热切换（`diy/rust/src/multi_capture.rs`）**：
   - 实现 `audio_capture::Capture` trait，对外保持恒定 `CaptureReceiver`；切换 `SystemAll` / `SelectedApps`（如 `QQMusic.exe`）/ `ExcludeApps`（如 `WeChat.exe`）时仅在后台线程原子替换 WASAPI 捕获句柄，AirPlay 2 会话零中断。
3. **`SoundbarController` 局域网硬件直控（`diy/rust/src/soundbar_control.rs`）**：
   - 直连 `http://<ip>:8080/api/getData` 与 `POST /api/setData`（<5 ms 内网往返），推流前自动从 `networkStandby` 唤醒 Q95K 并施加防炸音安全音量保护；支持 0–100 物理音量、最大音量锁、静音、Bass/Treble/Balance (-10..+10 dB)、等响度与前面板 LED 亮度控制。

## 4. 性能预算与自动验证门禁

- **性能预算**：
  - 本地 `UltraLow` 发送预热缓冲：`24ms`（上限 `64ms`），Windows `timeBeginPeriod(1)` + MMCSS 高优先级线程发送抖动 `< 0.2ms`；
  - 单个源码文件 ≤ 500 行，单个函数 ≤ 80 行；前端 `admin-ui-audit` 0 错误、0 提醒。
- **自动验证门禁（`.ankotti/project.json` -> `verify`）**：
  1. `node diy/check.mjs`：上游单行 Hook、注册表完整性与 `diy/` 文件 ≤ 500 行门禁；
  2. `npm --prefix diy/admin-ui run audit`：`@ankotti/admin-ui@9.14.1` 规范静态审计（0 错误、0 提醒）；
  3. `npm --prefix diy/admin-ui run build`：TypeScript 严格检查与 Vite 生产打包；
  4. `cargo test`：Rust 协议编码、低延迟策略、音源路由与引擎单测。
