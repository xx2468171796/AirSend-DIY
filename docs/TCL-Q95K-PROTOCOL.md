# TCL Q95K / StreamUnlimited StreamSDK 回音壁局域网控制与低延迟 AirPlay 2 协议实战手册

本文档完整沉淀了在 Windows 平台上针对 **TCL Q95K（9.1.4 杜比全景声回音壁）** 及同系搭载 **StreamUnlimited StreamSDK** 固件的回音壁（如 TCL Q85H / Q75H / 部分 JBL / Sennheiser Ambeo / Sony / Bang & Olufsen StreamSDK 机型）进行**超低延迟无损无线推流**与**电脑端全功能直控**的协议细节与踩坑解决方案。无论你是人类开发者还是 AI Agent，都可以直接复用本文档中的 HTTP 接口与算法实现自己的控制器。

---

## 一、设备端口拓扑（以 TCL Q95K 为例）

在同一局域网下，TCL Q95K 暴露两个核心 TCP 服务端口：

| 端口 | 协议 / 服务标识 | 用途 |
| --- | --- | --- |
| `7000/tcp` (+ 动态 UDP) | `AirPlay;2.7.1` / `AirTunes/366.0` | Apple AirPlay 2 实时无损 ALAC (`44.1kHz / 16-bit / Stereo`) 无线音频流、RTSP 控制与 `SET_PARAMETER volume` |
| `8080/tcp` | `StreamUnlimited StreamSDK` HTTP JSON API | 电源唤醒/待机、物理绝对音量 (`0–100`)、最大音量上限 (`maxVolume`)、硬件静音、机身屏幕亮度、待机屏显、播放/暂停/上下曲控制 |

---

## 二、`8080` 端口 StreamSDK HTTP 直控 API（免配对、跨语言通用）

所有接口均为标准 HTTP `GET` 请求，返回 JSON（注意：回音壁 HTTP Server 常使用 `Transfer-Encoding: chunked`，若用裸 Socket 需解析 chunked 编码，参考 [`diy/rust/src/soundbar_control.rs`](../diy/rust/src/soundbar_control.rs)）。

### 1. 读取节点数据：`GET /api/getData`

```http
GET http://<SOUNDBAR_IP>:8080/api/getData?path=<URL编码路径>&roles=@all HTTP/1.1
```

常用有效 `path` 清单：

| 功能 | `path` 参数 | 返回值示例与字段位置 |
| --- | --- | --- |
| 当前物理音量 (`0–100`) | `player:volume` | `value.i32_ = 20` |
| 硬件最大音量天花板 | `settings:/mediaPlayer/maxVolume` | `value.i32_ = 75` |
| 静音状态 | `settings:/mediaPlayer/mute` | `value.bool_ = false` |
| 电源状态（在线 / 网络待机） | `powermanager:target` | `value.powerTarget.target = "online"` 或 `"networkStandby"` |
| 设备真实型号 / 名称 | `settings:/deviceName` | `value.string_ = "TCL Q95K-4953"` |
| 机身 LED 屏幕亮度 (`0–100`) | `settings:/display/brightness` | `value.i32_ = 50` |
| 待机屏幕常显开关 | `settings:/display/standby` | `value.bool_ = true` |

### 2. 写入 / 执行控制命令：`GET /api/setData`

```http
GET http://<SOUNDBAR_IP>:8080/api/setData?path=<URL编码路径>&role=activate&value=<URL编码JSON> HTTP/1.1
```

> 注意：部分设置项使用 `role=value`，动作触发项（如电源、切歌、主音量激活）使用 `role=activate`。

可以直接通过 `curl` 或任意语言复用的请求示例：

#### (1) 唤醒回音壁 / 切入待机
```bash
# 唤醒回音壁（推流前自动唤醒）
curl -G "http://192.168.5.109:8080/api/setData" \
  --data-urlencode "path=powermanager:goNetworkStandby" \
  --data-urlencode "role=activate" \
  --data-urlencode 'value={"go":false}'

# 让回音壁进入网络待机
curl -G "http://192.168.5.109:8080/api/setData" \
  --data-urlencode "path=powermanager:target" \
  --data-urlencode "role=activate" \
  --data-urlencode 'value={"target":"networkStandby"}'
```

#### (2) 设置回音壁音量（含突破旧 `maxVolume` 锁死与双路径写入）
```bash
# 1. 若目标音量 > 当前 maxVolume，先抬升 maxVolume
curl -G "http://192.168.5.109:8080/api/setData" \
  --data-urlencode "path=settings:/mediaPlayer/maxVolume" \
  --data-urlencode "role=value" \
  --data-urlencode 'value={"type":"i32_","i32_":60}'

# 2. 同步写入 player:volume 与 settings:/mediaPlayer/volume
curl -G "http://192.168.5.109:8080/api/setData" \
  --data-urlencode "path=player:volume" \
  --data-urlencode "role=activate" \
  --data-urlencode 'value={"type":"i32_","i32_":20}'
```

> **关键铁律（为什么很多工具在 AirPlay 推流时改不了 TCL 回音壁音量）**：
> 当 AirPlay 2 RTSP 会话处于 `RECORD` 活跃推流状态时，回音壁的音量由 **AirPlay RTSP `SET_PARAMETER` (`volume: -30.000000..0.000000` dB)** 接管！
> - Q95K 固件内部将 AirPlay `-30 dB .. 0 dB` 线性映射为物理音量 `0 .. 100%`（即 `-24.0 dB` = `20%`，`-6.0 dB` = `80%`，`-144.0 dB` = 静音）。
> - 如果发送端使用常见开源库的默认 `0.75 ~ 0.80` 线性标量，连接瞬间会把回音壁直接顶到 **80% 巨响**！
> - 正确做法：推流期间必须**同时下发 RTSP `SET_PARAMETER volume` 与 `:8080` `player:volume`**，并将目标百分比 `pct` 按 `dB = -30.0 + (pct / 100.0) * 30.0` 换算后传入 RTSP 通道（详见 [`soundbar_control.rs`](../diy/rust/src/soundbar_control.rs)）。

#### (3) 静音控制与媒体切歌
```bash
# 硬件静音 / 解除静音
curl -G "http://192.168.5.109:8080/api/setData" \
  --data-urlencode "path=settings:/mediaPlayer/mute" \
  --data-urlencode "role=value" \
  --data-urlencode 'value={"type":"bool_","bool_":true}'

# 播放暂停 / 上一曲 / 下一曲 (playPause | previous | next)
curl -G "http://192.168.5.109:8080/api/setData" \
  --data-urlencode "path=player:player/control" \
  --data-urlencode "role=activate" \
  --data-urlencode 'value={"control":"playPause"}'
```

### 3. 重要排坑：为什么 `:8080` 的 `tone` / `eq` 调音接口没有效果？

实测读取 `http://<IP>:8080/api/getRows?path=ui:/settings/audio&roles=@all` 可见：
- `ui:/settings/audio/tone`（高低音）、`ui:/settings/audio/eq`、`ui:/settings/audio/balance` 在 TCL Q95K 的 StreamUnlimited 网络模块中均标记为 **`"disabled": true`**！这是因为 Q95K 的功放与低音炮分频由主控 MCU 管理，并未桥接到 StreamSDK Web 节点。
- **正确方案**：在电脑发送端编码 ALAC 之前运行 64-bit Biquad 实时母带 DSP（见 [`diy/rust/src/dsp_eq.rs`](../diy/rust/src/dsp_eq.rs)），不仅能实现比硬件更精细的 5 段参量均衡 + `90Hz` 无线低音炮冲击力增强 + `6.5kHz` 空气感高频 + M/S 声场扩展，还能让电脑音箱与回音壁享有一模一样的音色。

---

## 三、AirPlay 2 (`AirTunes/366.0`) 零断音与超低延迟核心修复

手机自带 AirPlay 投音通常有 **2000 ms（2 秒）** 固定延迟；而普通第三方开源 AirPlay 2 库直接改小延迟连接 TCL Q95K 时，会出现**完全无声**或**每隔几秒暂停-播放-暂停**。本仓库根治了以下 4 个底层协议问题：

1. **`RECORD` 后禁止裸发 `FLUSH(seq=0, rtptime=0)`**：`AirTunes/366.0` 收到无后续重锚定的 `FLUSH` 会一直停留在冲刷静音态。
2. **`PT=84` 同步包必须在实时发送线程打戳**：若在主循环打好 NTP 时间戳再排进发送通道，排队抖动会让 `cur_pos_rtp` 与墙钟偏移，诱发接收端反复重同步。
3. **`SETUP latencyMax` 必须与实际目标延迟解耦**：
   - Q95K 的 9.1.4 无线低音炮与无线后环绕存在约 `220 ms` 的专有 5.8GHz 无线重传底线（低于 `220 ms` 物理上无法出声）。
   - 若在 RTSP `SETUP` 中把 `latencyMax` 设得等于目标播放延迟（例如都设 `320 ms`），Wi-Fi 只要突发抖动 1 个包就会撑爆回音壁环形缓冲区导致断音。
   - **黄金公式**：`SETUP latencyMin = min(latency_ms, 250ms)`，`SETUP latencyMax = max(2500ms, latency_ms + 1000ms)`（让回音壁分配 `2.5~3 秒` 的宽裕内存池），再由 `PT=84` 的 `next_pkt - cur_pos` 精确控制实际听感延迟在 **`250–320 ms`**（最高可调至 `2000 ms`）。
4. **避免在推流期间高频轮询 `:8080`**：Q95K 单核流媒体模块在高频 HTTP 轮询下会抢占实时音频解包线程，本仓库仅在窗口聚焦或用户操作时按需请求 `:8080`。

---

## 四、Windows 单独软件播放与「电脑 + 回音壁」零回声同步原理

1. **WASAPI 单进程抓音铁律**：Windows 10/11 的 `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` 取流点位于应用会话 `ISimpleAudioVolume` **之后**。千万不要为了“只让回音壁响”去静音 `QQMusic.exe` 的应用会话，否则抓出来的音频全是 `0`！
2. **双端零回声同步（`0–2000 ms`）**：
   - 当用户开启「电脑 + 回音壁 同时同步播放」时，电脑声卡比 AirPlay 回音壁快几百毫秒，直接同时放会产生严重重音回声。
   - 本仓库自动识别虚拟声卡链路（如 `FxSound Speakers -> 物理声卡/蓝牙耳机`），在 `Sync` 模式下仅静音桥接会话阻断未延迟直通声，再由 [`local_sync.rs`](../diy/rust/src/local_sync.rs) 将经过同一套 EQ 的音频延迟 `sync_delay_ms`（`0–2000 ms` 无锁实时可调）后送入物理声卡。
3. **麦克风 Chirp 匹配滤波一键自动校准**：
   - [`auto_calibrate.rs`](../diy/rust/src/auto_calibrate.rs) 依次向电脑音箱与回音壁发送 100ms `900Hz -> 3400Hz` 线性调频扫频脉冲，用电脑麦克风录制 5 秒音频做匹配滤波互相关峰值检测，自动算出两台设备的真实声波到达时间差（含蓝牙耳机自身延迟与房间声速传播延迟）并一键对齐。

---

## 五、蓝牙 BLE GATT 主控 MCU 直控协议（输入源切换 / 原厂音效 / 9.1.4 硬件功放声道直控）

TCL Q95K 的物理输入源切换（`电视 HDMI eARC / HDMI IN 1 / HDMI IN 2 / 光纤 / 蓝牙 / USB`）、机身硬件音效（`标准 / 影院 / 音乐 / 人声 / 游戏 / 体育`）与 **9.1.4 物理功放各声道硬件增益** 均运行在主控 MCU 上，通过低功耗蓝牙 **BLE GATT** 免配对直通控制（完整实现见 [`diy/rust/src/tcl_ble.rs`](../diy/rust/src/tcl_ble.rs) 与双场景快照引擎 [`diy/rust/src/soundbar_takeover.rs`](../diy/rust/src/soundbar_takeover.rs)）：

- **广播名称**：`tcl_B14Q95K0_XXXX`（注意：回音壁同时只接受 1 个 BLE 连接，桌面端应采用 `<400 ms` 按需短连接事务并立即 `Close()`，避免锁死手机《TCL Home》App）。
- **Service UUID**：`0000f500-0000-1000-8000-00805f9b34fb`
  - **Write Characteristic**：`e49a25e0-f69a-11e8-8eb2-f2801f1b9fd1` (`WriteWithoutResponse`)
  - **Notify Characteristic**：`e49a28e1-f69a-11e8-8eb2-f2801f1b9fd1` (`Notify`)
- **14 字节标准指令帧结构**：
  ```text
  [ 0x52, 0x43, 0x01, <ftype>, 0x00, <checksum>, 0x00, 0x06, 0x00, <cmd>, <idx>, <val>, 0x00, 0x00 ]
  ```
  其中 `0x52 0x43` 为 `"RC"` 魔数，`checksum = sum(bytes[6..14]) & 0xFF`。

| 指令说明 | `ftype` | `cmd` | `idx` / `val` 参数定义 | Notify 返回说明 |
| --- | --- | --- | --- | --- |
| 读取 199B 全量状态快照 | `0x05` | `0x01` | `idx=0, val=0` | `pkt[14]`=电源, `pkt[23]`=输入源, `pkt[13]`=音效模式, `pkt[22]`=静音, `pkt[25]-6`=低音档位 |
| 切换物理输入源 | `0x01` | `0x0F` | `1`=HDMI eARC, `2`=光纤, `4`=USB, `5`=蓝牙, `6`=HDMI 1, `7`=HDMI 2 (`8`=Wi-Fi 自动触发) | `0x91` |
| 切换机身硬件音效模式 | `0x01` | `0x05` | `0`=Standard(纯净直通), `1`=Voice, `2`=Music, `3`=Movie(影院), `4`=Game, `5`=Sports, `6`=Custom | `0x87` |
| 电源开关切换 (Toggle) | `0x01` | `0x06` | `val=0`（需先读 `pkt[14]` 做幂等判断） | `0x88` |
| 硬件夜间稳音 / 对白增强 | `0x01` | `0x02` / `0x04` | `0`=关闭, `1`=开启 | `0x84` / `0x86` |
| 读取 9.1.4 硬件功放声道 JSON | `0x01` | `0x2A` | `val=0` | 返回 `{"center":1,"frontTop":4,"side":1,"wide":1,"rear":4,"front":3,"surroundState":0,"height":3,"subwoofer":1}` |
| 写入单个硬件功放声道增益 | `0x01` | `0x26` | `idx`: `0`=center, `1`=frontTop, `2`=side, `3`=wide, `4`=rear, `5`=height, `6`=subwoofer, `7`=front (`val`: `-5..+5` i8 补码); `idx=8`=surroundState (`0..2`) | 返回最新 `0x2A` JSON |
| 读取 7 段硬件 EQ / 固件版本 | `0x01` | `0x29` / `0x18` | `val=0` | 返回 7 段硬件 EQ JSON / `DSP:047HDMI:021WL:032MCU:021` |
