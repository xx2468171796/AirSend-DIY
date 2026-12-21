# 交接说明（2026-12-21）

给接手的 AI / 开发者：先读本文件，再读 [`.ankotti/MEMORY.md`](../.ankotti/MEMORY.md)、[`DIY.md`](../DIY.md)、[`docs/architecture.md`](architecture.md)。

## 1. 项目概览
Windows 桌面程序（Tauri + Rust + `@ankotti/admin-ui@9.14.1`），把电脑声音（整机 / 单独某个软件如 QQ 音乐 / 排除微信等）以 AirPlay 2 无损低延迟推送到局域网 **TCL Q95K 回音壁**（`192.168.5.109:7000` AirPlay + `8080` StreamSDK），支持**电脑与回音壁同时播放**、**双端音量独立调节**以及 **8 种调音模式 + 5 段实时数字均衡器 + Q95K 硬件 DSP 全量调节**。

- 仓库：Gitea `admin/airsend-diy`，工作分支 `diy`（`main` 只跟上游 `Pabldi08/AirSend`，严禁直接改动上游 `ui/`）。
- 规范：所有 `diy/` 文件 ≤ 500 行、函数 ≤ 80 行；上游单行接入点全部登记在 `diy/registry.json`。

## 2. 构建与门禁命令
```powershell
node diy/check.mjs --doc
npm --prefix diy/admin-ui run audit; npm --prefix diy/admin-ui run build
$env:CARGO_HOME = 'D:\BuildEnv\cargo'; $env:RUSTUP_HOME = 'D:\BuildEnv\rustup'
$env:CARGO_TARGET_DIR = 'D:\BuildEnv\airsend-target'
cargo test -p airsend-diy
cargo build --release -p conexion-airplay
# 编译产物: D:\BuildEnv\airsend-target\release\conexion-airplay.exe
# 本机运行副本: f:\AI\airsend-diy\release\AirSend-DIY.exe（/release/ 已在 .gitignore 忽略）
```
- 运行日志：`%APPDATA%\ConexionAirPlay\logs\app.log.<日期>`
- 配置文件：`%APPDATA%\com.pablodiaz.conexionairplay\diy-routing.json` 与 `settings.json`

## 3. 已完成的核心能力与踩坑铁律
1. **为什么之前「单独只播某个软件」完全没声音（已根治）**：
   - Windows 10/11 的 `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` 取流点位于应用会话 `ISimpleAudioVolume` **之后**！旧逻辑调用 `SessionMuter` 把 `QQMusic.exe` 会话静音后，抓出来的 PCM 直接变成全 0（`rms = 0.0..0.5`）。
   - **铁律**：绝不在抓音期间对应用会话调 `ISimpleAudioVolume::SetMute(true)`！启动时 `pc_audio::restore_on_startup` 会自动解除遗留的应用会话静音。
2. **为什么之前「电脑和回音壁同时播放」失败（已根治）**：
   - 本机默认 `eConsole` 是虚拟音效驱动 `FxSound Speakers`，其下游输出到物理硬件端点 `Headphones (QCC3095-HIFI Audio)`（记录在 `settings.json` `audio_options.device_id`）。
   - 现由 `pc_audio.rs` 仅针对目标物理硬件端点控制 `IAudioEndpointVolume`（绝不静音 `FxSound Speakers`），且切换 `local_output`（`sync` 电脑+回音壁同播 ↔ `soundbar_only` 只让回音壁响）不触发 `HotSwitchCapture` 重启、不调上游 `save_audio_options`（避免 `stop_before_source_change`），播放途中 <5ms 无感秒切。
3. **周期性暂停播放与 80% 音量跳变（已根治）**：
   - `PT=84` 移入 `sender_thread_main` 发送瞬间打实时 NTP 戳；`SETUP latencyMax >= 2000ms` 分配充足环形缓冲余量，实际播放延迟默认 `320ms`（可选 `250 / 320 / 450 / 600 ms`）；`8080` 取消后台定时轮询，仅在窗口聚焦或手动操作时读取。
   - 回音壁音量默认 `20%` 并持久化记忆在 `saved_hw_volume`，通过 `airplay_scalar_for_hw_volume_capped` 反向抵消 Q95K `-30..0 dB -> 0..100` 曲线，默认 `60%` 安全上限（可在调音台开关解锁 `100%`）。
4. **全能调音台与完整多页界面（已交付）**：
   - 恢复 `b607502` 原版 4 页 `AdminShell` 完整界面，并新增 `dsp_eq.rs` 5 段实时 Biquad 数字均衡器 + 8 套软硬联动调音模式 + 电脑/回音壁双主音量实时滑块。
