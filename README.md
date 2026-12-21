<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="108" height="108" alt="AirSend-DIY Icon" />
</p>

<h1 align="center">AirSend-DIY · Windows 超低延迟无线投音与 TCL 回音壁全能控制系统</h1>

<p align="center">
  <strong>把 Windows 电脑声音（整机 / 单独某个软件如 QQ 音乐 / 排除微信提示音）以 250–320ms 超低延迟无损无线推送到 TCL Q95K 等 AirPlay 2 回音壁，并在电脑上直接控制回音壁音量、64 位实时调音台与「电脑 + 回音壁」毫秒级同步播放。</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg" alt="License: GPL-3.0-or-later"></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D4" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/Audio-ALAC%2044.1kHz%2F16bit%20Lossless-00B4D8" alt="Lossless ALAC">
  <img src="https://img.shields.io/badge/Soundbar-TCL%20Q95K%20%7C%20StreamSDK%20%7C%20AirPlay%202-F59E0B" alt="TCL Q95K & AirPlay 2">
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <a href="docs/TCL-Q95K-PROTOCOL.md">TCL Q95K 逆向控制协议手册</a> · <a href="llms.txt">AI Agent 调用索引 (llms.txt)</a> · <a href="DIY.md">上游定制架构</a>
</p>

---

## 为什么做这个开源项目？（解决的核心痛点）

如果你在局域网里有一台 **TCL Q95K（或 Q85H / Q75H 等支持 AirPlay 2 的回音壁）**，想用 Windows 电脑无线放歌、看视频，通常会遇到这一连串让人崩溃的问题：

1. **苹果手机 / 普通 AirPlay 延迟高达 2 秒**：切歌、暂停要等两秒才反应，电脑更没有原生好用的低延迟无损 AirPlay 2 发送端。
2. **现有开源 AirPlay 2 工具连 TCL 回音壁要么没声音、要么疯狂「暂停-播放-暂停」断音**：`AirTunes/366.0` 对 `PT=84/87` 时间戳、RTCP 长度头和环形缓冲区 `latencyMax` 极其敏感，参数稍不对就会静音或周期性断流。
3. **重连瞬间回音壁音量突然飙到 80% 炸音，或者在电脑上拉音量条根本控不动回音壁**：回音壁同时存在 AirPlay RTSP `-30..0 dB` 与局域网 `:8080` StreamSDK 两套音量通道，单改一边会互相打架。
4. **回音壁网页/接口里的 EQ 调音完全没效果**：实测 TCL Q95K 固件中 `:8080` 的 `tone` / `eq` 节点均为 `disabled: true` 空节点，直接调硬件接口没有任何音色变化。
5. **想让「电脑音箱 + 回音壁」同时响组成环绕声场，但两边声音一前一后全是回音**；或者想**单独只把 QQ 音乐投到回音壁**（不投微信语音/系统提示音），一开应用静音抓出来的声音直接变成全 0。

**AirSend-DIY** 基于 [Pabldi08/AirSend](https://github.com/Pabldi08/AirSend) 深度改造，把上述问题一次性全部打通。

---

## 核心功能特性

| 模块 | 能力说明 |
| --- | --- |
| **超低延迟无损无线推流 (`250–2000 ms`)** | 采用 Apple ALAC `44.1kHz / 16-bit` 无损编码；针对 TCL Q95K 9.1.4 无线低音炮/后环绕物理窗口深度优化，日常近距离 **`250–320 ms` 连续播放零断音**，同时支持 **`250 / 320 / 450 / 600 / 1200 / 2000 ms`** 全量程精细调节（底层预留 `+1000~3000 ms` 环形缓冲防溢出）。 |
| **电脑直控回音壁硬件 (`RTSP + :8080` 双链路)** | 免遥控器在电脑上实时拖动调节回音壁物理主音量（100ms 实时响应）、**默认 `20%` 安全初始音量记忆 + `60%` 防炸音上限保护**（可一键解锁 `100%`）、三重瞬时静音、待机自动唤醒、机身 LED 屏幕亮度调节、上下曲/暂停控制。 |
| **64 位实时母带调音台 (`dsp_eq.rs`)** | 绕过 Q95K 固件禁用的空 EQ 节点，内置 44.1kHz 64-bit 7 级 Biquad 数字音频引擎：**8 种一键调音模式**（原声直通 / Hi-Fi 音乐 / 澎湃超重低音 / 清澈人声 / 杜比影院宽广声场 / 摇滚现场 / 电子 ACG / 夜间防扰）+ **5 段参量均衡器** + **`90Hz` 低音炮重击增强** + **`6.5kHz` 高音通透度** + **`50%–200%` M/S 立体声场扩展** + 软限幅防破音，拖动滑块 60ms 即时变音。 |
| **电脑 + 回音壁零重音同步 & 自动声学校准** | 支持「电脑 + 回音壁 同时同步播放 / 只让回音壁响 / 只让电脑响」一键无感秒切；内置 **`0–2000 ms` 本机动态延迟补偿线**（兼容 FxSound 等虚拟声卡环境）+ **一键麦克风 Chirp 扫频自动声学校准** + **木鱼同步节拍测试音**，让电脑音箱与回音壁严丝合缝同相发声。 |
| **单独播放指定软件（播放中零断连热切换）** | 基于 Windows 10/11 WASAPI Process Loopback，支持 **整机全部声音**、**只播已选软件（如单独只播 QQ 音乐 / 网易云音乐 / Spotify）**、**排除打扰软件（剔除微信/企业微信/钉钉提示音）**，推流途中点击即切，不断连不报错。 |
| **单独控制每个音箱与回音壁声道单元 (`speaker_channels.rs`)** | 既支持电脑音箱与多台局域网 AirPlay 无线音箱各自独立音量/静音/断开，也支持基于 `115Hz` Linkwitz-Riley 分频与 Illusonic M/S 矩阵单独控制回音壁 **左前 / 中置人声 / 右前 / 独立无线低音炮 / 无线后环绕** 五组单元音量、夜间一键只关无线低音炮与**单只音箱发声定位试音**。 |
| **四档无线推送音质与弱网抗抖 (`stream_quality.rs`)** | 默认 `44.1kHz/16-bit` CD 级真无损（`~950 kbps`）；Wi-Fi 信号弱或隔墙拥挤时可播放中无感秒切 **高清抗抖档 (-30% 包体积)**、**弱网流畅档 (-50% 包体积)**、**极弱信号保连档 (-65% 包体积)**，大幅降低无线丢包重传且不影响本机无损回放。 |

---

## 面向 AI Agent 与二次开发的快速调用指南（内置 `127.0.0.1:18960` AI 实时监控与调音 API）

`AirSend-DIY.exe` 启动后会自动在本机回环地址 **`http://127.0.0.1:18960`** 开启**实时声学频谱遥测与精细调音直控接口**，任何运行在本机的 AI 助手（**Claude Code / Cursor / Codex / Antigravity / Python / `curl`**）无需进入界面即可实时读取正在播放的 **10 段频谱能量 (`31Hz–16kHz dBFS`)、RMS/峰值电平、限幅压缩量与声学诊断建议**，并直接按 **`0.1 dB` 精度**微调 10 段 EQ、对白清晰度、电子管温暖谐波、28Hz 防轰头滤波、低音炮分频点及各音箱声道音量（桌面界面滑块会实时同步跟随跳动！）：

```bash
# 1. AI 实时监控当前播放音乐的 10 段频谱能量 (dBFS) 与声学诊断建议
node diy/ai-ctl.mjs monitor
# 或直接 HTTP 请求：
curl http://127.0.0.1:18960/api/monitor

# 2. AI 按 0.1dB 精度实时精细调音（例如削减 125Hz 客厅驻波 -2.4dB，提亮 2kHz 人声 +1.8dB，开启 28Hz 防轰头与 35% 对白清晰度）
node diy/ai-ctl.mjs eq 125=-2.4 2k=+1.8 16k=+2.2 clarity=35 warmth=20 subsonic=on

# 3. AI 单独控制各子音箱声道与低音炮分频点 (60–180Hz)
node diy/ai-ctl.mjs channel sub=120 center=115 surround=135 xover=110
```

同时仓库根目录下提供：
1. **[`llms.txt`](llms.txt)**：专为大模型整理的问题根因索引、`127.0.0.1:18960` HTTP 接口规范、`diy/ai-ctl.mjs` CLI 用法与 Tauri `diy_dispatch` 全量接口表。
2. **[`docs/TCL-Q95K-PROTOCOL.md`](docs/TCL-Q95K-PROTOCOL.md)**：TCL Q95K / StreamUnlimited StreamSDK `:8080` HTTP JSON 接口完整逆向文档。

### 核心代码模块速览

```text
diy/
├── rust/src/
│   ├── soundbar_control.rs   # TCL Q95K :8080 StreamSDK HTTP 直控 + RTSP 音量曲线反演 + 20% 记忆保护
│   ├── dsp_eq.rs             # 64-bit 7 级 Biquad 实时调音台（5 段 EQ + 低音炮 + 高音 + M/S 声场 + 限幅器）
│   ├── local_sync.rs         # 电脑本机 0–2000ms 无锁动态延迟同步回放引擎 + 木鱼校准节拍器
│   ├── auto_calibrate.rs     # 100ms 线性调频 Chirp 扫频脉冲 + 麦克风匹配滤波互相关自动声学校准
│   ├── pc_audio.rs           # Windows 物理声卡主音量直控 + 虚拟声卡（FxSound 等）桥接会话静音隔离
│   ├── win_loopback.rs       # Windows 10/11 WASAPI 单进程音频环回捕获（不静音应用会话，杜绝全零静音）
│   ├── multi_capture.rs      # 整机 / 单软件独播 / 排除应用 播放途中零断连热切换器
│   ├── latency.rs            # 250–2000ms 缓冲档位与 SETUP latencyMax 防溢出余量计算
│   └── hooks.rs              # Tauri IPC 统一网关 (diy_dispatch) 与上游单行无侵入 Hook 挂载
├── admin-ui/                 # 桌面多标签页无边框控制台前端（含预构建产物，开箱即编译）
├── registry.json             # 上游单行 Hook 注册表（支持 15 分钟内无痛跟进上游新版本）
└── check.mjs                 # 架构边界、单文件行数与 Hook 完整性自动门禁
```

---

## 下载与本地编译

### 方式一：直接下载开箱即用版
前往本仓库右侧 **[Releases](../../releases)** 页面下载最新编译好的 `AirSend-DIY-windows-x64.exe`，在连接了同一局域网 Wi-Fi 的 Windows 10 / Windows 11 电脑上双击即可自动发现回音壁并开始播放。

### 方式二：从源码编译（Rust + Tauri 2）

环境要求：
- Windows 10 (Build 20348+) 或 Windows 11 x64
- Rust Stable (`1.85+`, `x86_64-pc-windows-msvc`) 与 Visual Studio C++ Build Tools
- Node.js `20+`（可选，仓库已附带预构建前端资源，直接运行 `cargo build` 即可生成完整桌面程序）

```powershell
# 1. 克隆仓库
git clone https://github.com/xx2468171796/AirSend-DIY.git
cd AirSend-DIY

# 2. 运行架构门禁与核心声学/协议单元测试
node diy/check.mjs
cargo test -p airsend-diy

# 3. 编译 Windows Release 单文件桌面端可执行程序
cargo build --release -p conexion-airplay
# 输出产物位于: target\release\conexion-airplay.exe
```

---

## 常见问题排查（FAQ）

- **Q：为什么低于 250ms（比如 80ms / 100ms）在 TCL Q95K 上没有声音？**
  - A：TCL Q95K 是 9.1.4 物理多声道回音壁，主机条形音箱需要通过 5.8GHz 专有无线链路把音频分发给无线低音炮和两个无线后环绕音箱，硬件固有同步底线约 `220 ms`。在 `250–320 ms` 档位下即可获得该硬件物理极限下的最低延迟且全程不断音；若跨墙或网络极度拥挤，最高可拉到 **`2000 ms`**。
- **Q：电脑装了 FxSound / 虚拟音频增强软件，开启「电脑 + 回音壁 同时播放」会有回音吗？**
  - A：不会。程序会自动识别物理声卡端点并在同步模式下隔离 `FxSound.exe` 的直通桥接流，只输出经过 `0–2000 ms` 延迟补偿和同一套 EQ 调音后的同步音频。如果蓝牙音箱/回音壁链路延迟较大，直接向右拖动同步延迟滑块（最高支持 **`2000 ms`**）或点击右上角「一键自动声学校准」即可。

---

## 致谢与开源许可 (Credits & License)

本项目基于以下优秀的开源项目构建，并遵循相同的 **[GNU General Public License v3.0 or later (GPL-3.0-or-later)](LICENSE)** 协议开源：

- 上游桌面与音频引擎基座：[**Pabldi08/AirSend**](https://github.com/Pabldi08/AirSend) (`GPL-3.0-or-later`)
- AirPlay 2 协议栈实现：[**lmcgartland/airplay2-rs**](https://github.com/lmcgartland/airplay2-rs) (`GPL-3.0-or-later`, provenance 详见 [`vendor/airplay2-rs/PROVENANCE.json`](vendor/airplay2-rs/PROVENANCE.json))

欢迎遇到同样回音壁无线连接、低延迟 AirPlay 2 或双端声学同步问题的朋友 Star、提 Issue 或直接让你的 AI 调用本仓库！
