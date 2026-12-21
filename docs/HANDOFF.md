# 交接说明（2026-12-21）

给接手的 AI / 开发者：先读本文件，再读 [`.ankotti/MEMORY.md`](../.ankotti/MEMORY.md)、[`DIY.md`](../DIY.md)、[`docs/architecture.md`](architecture.md)。

## 1. 项目是什么
Windows 桌面程序（Tauri + Rust），把电脑声音（整机 / 只某些软件 / 排除微信）用 AirPlay 2 低延迟推到局域网里的 **TCL Q95K 回音壁**（`192.168.5.109`，AirPlay 端口 `7000`，StreamSDK 控制端口 `8080`），并在电脑上直接控制回音壁（音量、静音、开关机、高低音、灯光）。

- 仓库：Gitea `admin/airsend-diy`，**工作分支是 `diy`**（`main` 只跟上游 `Pabldi08/AirSend`，不要改）。
  克隆：`git clone -b diy https://s3.alonelife.top:32112/admin/airsend-diy.git`
- 规则：上游文件只加单行 `// DIY hook`，自定义代码放 `diy/rust/` 与 `diy/admin-ui/`，改动登记在 `diy/registry.json`。

## 2. 构建与运行
```powershell
node diy/check.mjs --doc
npm --prefix diy/admin-ui run audit; npm --prefix diy/admin-ui run build
$env:CARGO_TARGET_DIR = 'D:\BuildEnv\airsend-target'   # 本机习惯，可换
cargo test -p airsend-diy
cargo build --release -p conexion-airplay
# 产物 D:\BuildEnv\airsend-target\release\conexion-airplay.exe
# 本机运行副本 f:\AI\airsend-diy\release\AirSend-DIY.exe（/release/ 不入库）
```
- 运行日志：`%APPDATA%\ConexionAirPlay\logs\app.log.<日期>`，看 `receiver audio diagnostics` 行（`packets_sent` 每 10 秒应涨约 1250）。
- 配置：`%APPDATA%\com.pablodiaz.conexionairplay\diy-routing.json`（音源模式、谁来响、同步延迟）与 `settings.json`。

## 3. 当前状态（已完成）
- AirPlay 2 协议修复（PT=87/84 同步、SETPEERS、去掉 RECORD 后 FLUSH），Q95K 能稳定出声。
- 音源热切换：整机 / 只选中软件 / 排除软件，播放中不断连（`multi_capture.rs`、`win_loopback.rs`、`win_scanner.rs`）。
- 本地缓冲：`latency.rs`，**铁律 `resume_ms <= refill_ms`**，否则流卡死、回音壁无声（有单测）。
- 音量：Q95K 把 AirPlay 音量 0..1 映射到 0..`player:maxVolume`（当前 55）。连接时按机身音量换算（默认 **25**，上限 **60**），绝不发 1.0（`soundbar_control.rs::ensure_awake_for_streaming`）。
- 「谁来响」：只回音壁 / 电脑+回音壁同步 / 只电脑（`local_sync.rs` 本机延迟回放 + `session_mute.rs` 按应用会话静音，崩溃遗留靠 `diy-muted-sessions.txt` 恢复）。
- 界面：`@ankotti/admin-ui@9.14.1` 单屏双栏（`diy/admin-ui/src/App.tsx`、`SoundbarRemoteCard.tsx`），业主认可现在的界面，不要大改。

## 4. 待确认 / 待做（按优先级）
1. **业主耳听验证**：回音壁是否持续有声、无断续；同步模式下电脑与回音壁是否对齐（界面「同步校准」滑块，默认电脑延后 100ms；电脑音箱是蓝牙 QCC3095，自身有延迟）。
2. 日志里 `encoder_underruns` 在整机模式每秒约 20 次、`JITTER` 警告较多，但 `packets_sent` 满速、接收端有 100ms 缓冲，**可能听不出来**；若业主反馈有咔哒/断续，再从 `vendor/airplay2-rs/crates/airplay-audio/src/streamer.rs` 的 Buffering 逻辑与 `latency.rs` 参数入手（改完务必跑单测）。
3. 同步模式可考虑自动校准（用回音壁麦克风不可行，可做"拍手对齐"手动向导）。
4. `win_loopback.rs` 的 `run_filtered_loopback` 偏长，可拆分以满足函数 ≤ 80 行。

## 5. 踩过的坑
- 「指定软件」模式周期性卡顿：进程扫描不能放实时音频线程（已移到 `diy-proc-scanner`）；不要在 `DATA_DISCONTINUITY` 时清缓冲。
- 双音量条叠加导致声音极小：现只保留回音壁机身音量一条。
- 测试时回音壁音量默认 25，别开大吵到业主。
