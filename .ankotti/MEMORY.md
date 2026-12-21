# AirSend-DIY 项目记忆 (L1)

- **定位**：基于 `Pabldi08/AirSend` (v0.3.0) 的 Windows 超低延迟 AirPlay 2 无损无线音频推流与回音壁直控桌面端（`main` 跟官方上游，`diy` 为定制分支，Gitea: `admin/airsend-diy`）。
- **目标设备环境**：`TCL Q95K-4953` (`192.168.5.109:7000`, `AirPlay;2.7.1` / `AirTunes/366.0`，控制端口 `8080` StreamUnlimited StreamSDK)；本机默认 `eConsole` 为 `FxSound Speakers`，物理声卡端点为 `Headphones (QCC3095-HIFI Audio)`。
- **核心能力与关键修复**：
  1. **AirPlay 2 零断音协议栈**：修复 `PT=84` 发送线程实时 NTP 打戳与去重、移除 `RECORD` 后误发 `FLUSH`；Q95K 9.1.4 无线后环绕物理底线 ~220ms，固定 `SETUP latencyMax >= 2000ms` 防环形缓冲溢出，由 `PT=84` 控制 `250 / 320(默认) / 450 / 600 ms` 延迟。
  2. **单独软件播放 (`SelectedApps`) 与双端同播 (`pc_audio.rs`)**：**严禁对被抓取进程调用 `ISimpleAudioVolume::SetMute(true)`**（Windows 进程环回在会话静音之后取流，静音会话会导致单软件抓音 `rms=0` 无声！），也严禁静音 `FxSound Speakers` 虚拟增强端点；统一由 `pc_audio.rs` 在物理输出端点 `IAudioEndpointVolume` 层实时切换「电脑 + 回音壁同时播放」与「只让回音壁响」，支持 0–100% 电脑本机音量独立调节，播放中零断连秒切。
  3. **回音壁音量反向 dB 映射与持久化记忆**：Q95K 按 `(30+db)/30*100` 映射 AirPlay 音量，`airplay_scalar_for_hw_volume_capped` 精确反算并持久化在 `diy-routing.json` `saved_hw_volume`（默认 `20%`，默认 `60%` 安全上限，支持 `allow_full_volume` 解锁 `100%`）。
  4. **全能调音台 (`dsp_eq.rs` + `8080`)**：44.1kHz 零分配 5 段立体声 Biquad 实时数字均衡器（`60Hz/230Hz/910Hz/3.6kHz/14kHz` + Preamp）+ 8 大软硬联动调音模式（原声 / Hi-Fi 音乐 / 超重低音 / 清澈人声 / 杜比影院 / 摇滚 / 电子 ACG / 夜间柔音）+ Q95K 硬件 Bass/Treble/Balance/Loudness/9.1.4 环绕直控。
  5. **完整多页控制台**：`@ankotti/admin-ui@9.14.1` 4 页 `AdminShell`（无线音箱与推流、回音壁遥控与调音台、音源路由与低延迟、运行诊断与日志），播放期间对 `8080` 零后台轮询。
- **门禁与构建**：`node diy/check.mjs --doc`、`npm --prefix diy/admin-ui run audit`、`npm --prefix diy/admin-ui run build`、`cargo test -p airsend-diy`、`cargo build --release -p conexion-airplay`。
