//! Direct WinRT BLE GATT transport for TCL Q95K / Q-series / S-series main MCU (`tcl_ble.rs`).
//!
//! Uses short-lived transactional BLE connections (<400 ms) over Service `0000f500-...` so the
//! soundbar is never locked away from the user's phone `TCL Home` app when idle.

pub use crate::tcl_ble_proto::*;

use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};

static BLE_TX_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static CACHED_BLE_ADDR: AtomicU64 = AtomicU64::new(0);

pub fn set_cached_ble_addr(addr: u64) {
    if addr != 0 {
        CACHED_BLE_ADDR.store(addr, Ordering::Relaxed);
    }
}

pub fn cached_ble_addr() -> Option<u64> {
    let v = CACHED_BLE_ADDR.load(Ordering::Relaxed);
    (v != 0).then_some(v)
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;
    use windows::Devices::Bluetooth::Advertisement::{
        BluetoothLEAdvertisementReceivedEventArgs, BluetoothLEAdvertisementWatcher,
        BluetoothLEScanningMode,
    };
    use windows::Devices::Bluetooth::GenericAttributeProfile::{
        GattCharacteristic, GattClientCharacteristicConfigurationDescriptorValue,
        GattCommunicationStatus, GattDeviceService, GattValueChangedEventArgs, GattWriteOption,
    };
    use windows::Devices::Bluetooth::{BluetoothCacheMode, BluetoothLEDevice};
    use windows::Foundation::{AsyncStatus, IAsyncInfo, IAsyncOperation, TypedEventHandler};
    use windows::Storage::Streams::{DataReader, DataWriter};
    use windows_core::{GUID, Interface, RuntimeType};

    const SERVICE_F500: GUID = GUID::from_u128(0x0000f500_0000_1000_8000_00805f9b34fb);
    const WRITE_UUID: GUID = GUID::from_u128(0xe49a25e0_f69a_11e8_8eb2_f2801f1b9fd1);
    const NOTIFY_UUID: GUID = GUID::from_u128(0xe49a28e1_f69a_11e8_8eb2_f2801f1b9fd1);

    struct BleSessionGuard {
        svc: Option<GattDeviceService>,
        dev: Option<BluetoothLEDevice>,
    }

    impl Drop for BleSessionGuard {
        fn drop(&mut self) {
            if let Some(s) = self.svc.take() {
                let _ = s.Close();
            }
            if let Some(d) = self.dev.take() {
                let _ = d.Close();
            }
        }
    }

    /// Awaits a WinRT `IAsyncOperation<T>` with a hard deadline, explicitly calling `Cancel()` + `Close()`
    /// on timeout so hung BLE GATT discovery/writes never leak threads, handles, or `BLE_TX_LOCK`.
    fn await_op<T: RuntimeType>(
        op: IAsyncOperation<T>,
        timeout_ms: u64,
        stage: &str,
    ) -> Result<T, String> {
        let info: IAsyncInfo = op.cast().map_err(|e| format!("BLE {stage} cast: {e}"))?;
        let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            match info.Status().map_err(|e| format!("BLE {stage} status: {e}"))? {
                AsyncStatus::Started => {
                    if std::time::Instant::now() >= deadline {
                        let _ = info.Cancel();
                        let _ = info.Close();
                        return Err(format!("回音壁蓝牙 BLE {stage}超时 ({timeout_ms}ms)"));
                    }
                    thread::sleep(Duration::from_millis(15));
                }
                AsyncStatus::Completed => {
                    let res = op.GetResults().map_err(|e| format!("BLE {stage}: {e}"));
                    let _ = info.Close();
                    return res;
                }
                AsyncStatus::Error => {
                    let code = info.ErrorCode().map(|h| h.0).unwrap_or(-1);
                    let _ = info.Close();
                    return Err(format!("回音壁蓝牙 BLE {stage}失败 (0x{code:08X})"));
                }
                _ => {
                    let _ = info.Close();
                    return Err(format!("回音壁蓝牙 BLE {stage}已取消"));
                }
            }
        }
    }

    pub fn scan_tcl_ble_addr(timeout_ms: u64) -> Result<(u64, String), String> {
        let watcher = BluetoothLEAdvertisementWatcher::new().map_err(|e| e.to_string())?;
        let _ = watcher.SetScanningMode(BluetoothLEScanningMode::Active);
        let (tx, rx) = mpsc::channel::<(u64, String)>();
        let handler = TypedEventHandler::<
            BluetoothLEAdvertisementWatcher,
            BluetoothLEAdvertisementReceivedEventArgs,
        >::new(move |_, args| {
            if let Some(a) = args.as_ref() {
                let addr = a.BluetoothAddress().unwrap_or(0);
                if addr == 0 {
                    return Ok(());
                }
                let ad_opt = a.Advertisement().ok();
                let name = ad_opt
                    .as_ref()
                    .and_then(|ad| ad.LocalName().ok())
                    .map(|h| h.to_string_lossy())
                    .unwrap_or_default();
                let has_f500 = ad_opt
                    .as_ref()
                    .and_then(|ad| ad.ServiceUuids().ok())
                    .is_some_and(|uuids| {
                        (0..uuids.Size().unwrap_or(0))
                            .any(|i| uuids.GetAt(i).ok() == Some(SERVICE_F500))
                    });
                let lower = name.to_ascii_lowercase();
                if has_f500 || lower.starts_with("tcl_") || lower.contains("q95k") {
                    let _ = tx.send((addr, name));
                }
            }
            Ok(())
        });
        let token = watcher.Received(&handler).map_err(|e| e.to_string())?;
        watcher.Start().map_err(|e| e.to_string())?;
        let found = rx.recv_timeout(Duration::from_millis(timeout_ms));
        let _ = watcher.Stop();
        let _ = watcher.RemoveReceived(token);
        let (addr, name) = found.map_err(|_| {
            "未扫描到 TCL 回音壁蓝牙 BLE 广播（请确认手机 TCL Home App 未独占连接）".to_string()
        })?;
        set_cached_ble_addr(addr);
        Ok((addr, name))
    }

    fn write_pkt(ch: &GattCharacteristic, pkt: &[u8]) -> Result<(), String> {
        let writer = DataWriter::new().map_err(|e| e.to_string())?;
        writer.WriteBytes(pkt).map_err(|e| e.to_string())?;
        let buf = writer.DetachBuffer().map_err(|e| e.to_string())?;
        let op = ch
            .WriteValueWithOptionAsync(&buf, GattWriteOption::WriteWithoutResponse)
            .map_err(|e| e.to_string())?;
        let st = await_op(op, 750, "写入指令")?;
        if st != GattCommunicationStatus::Success {
            return Err(format!("BLE write failed: {st:?}"));
        }
        Ok(())
    }

    fn drain_packets(
        rx: &mpsc::Receiver<Vec<u8>>,
        wait_ms: u64,
        stop_on_status: bool,
        st: &mut BleHardwareStatus,
    ) {
        let deadline = std::time::Instant::now() + Duration::from_millis(wait_ms);
        while let Ok(b) = rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
            if b.len() >= 26 && b[0] == 0x52 && b[1] == 0x43 && b[3] == 0x05 {
                parse_status_199(&b, st);
                if stop_on_status {
                    break;
                }
            } else if b.len() > 12 && b[0] == 0x52 && b[1] == 0x43 && b[9] == CMD_GET_CHANNELS && b[10] == b'{' {
                if let Ok(ch) = serde_json::from_slice::<BleChannelTrims>(&b[10..]) {
                    st.channels = ch.clamped();
                }
            } else if b.len() > 12 && b[0] == 0x52 && b[1] == 0x43 && b[9] == CMD_GET_EQ7 && b[10] == b'{' {
                if let Ok(eq) = serde_json::from_slice::<BleEq7Band>(&b[10..]) {
                    st.eq_7band = Some(eq);
                }
            } else if b.len() > 12 && b[0] == 0x52 && b[1] == 0x43 && b[9] == CMD_FW_VERSION {
                st.firmware_info = String::from_utf8_lossy(&b[10..]).trim().to_string();
            }
        }
    }

    fn apply_single_action(
        w_ch: &GattCharacteristic,
        st: &BleHardwareStatus,
        act: &BleAction,
    ) {
        match *act {
            // NEVER fire blind toggle/state commands unless `status_valid` is true and state differs!
            BleAction::SetPower(target_on) if st.status_valid && st.power_on != target_on => {
                let _ = write_pkt(w_ch, &build_frame(CMD_POWER_TOGGLE, 0, 0x01));
                thread::sleep(Duration::from_millis(180));
            }
            BleAction::SetPower(_) => {}
            BleAction::SetMute(m) if !st.status_valid || st.muted != m => {
                let _ = write_pkt(w_ch, &build_frame(CMD_MUTE, u8::from(m), 0x01));
                thread::sleep(Duration::from_millis(70));
            }
            BleAction::SetMute(_) => {}
            BleAction::SetInput(code) => {
                let _ = write_pkt(w_ch, &build_frame(CMD_INPUT, code, 0x01));
                thread::sleep(Duration::from_millis(120));
            }
            BleAction::SetSoundMode(mode) if !st.status_valid || st.sound_mode_code != mode.min(6) => {
                let _ = write_pkt(w_ch, &build_frame(CMD_SOUND_MODE, mode.min(6), 0x01));
                thread::sleep(Duration::from_millis(90));
            }
            BleAction::SetSoundMode(_) => {}
            BleAction::SetToneLevel(lvl) if !st.status_valid || st.tone_level != lvl.clamp(-5, 5) => {
                let raw = (lvl.clamp(-5, 5) + 6) as u8;
                let _ = write_pkt(w_ch, &build_frame(CMD_TONE_LEVEL, raw, 0x01));
                thread::sleep(Duration::from_millis(70));
            }
            BleAction::SetToneLevel(_) => {}
            BleAction::SetNightMode(on) if !st.status_valid || st.night_mode != on => {
                let _ = write_pkt(w_ch, &build_frame(CMD_NIGHT_MODE, u8::from(on), 0x01));
                thread::sleep(Duration::from_millis(70));
            }
            BleAction::SetNightMode(_) => {}
            BleAction::SetVoiceEnhance(on) if !st.status_valid || st.voice_enhance != on => {
                let _ = write_pkt(w_ch, &build_frame(CMD_VOICE_ENHANCE, u8::from(on), 0x01));
                thread::sleep(Duration::from_millis(70));
            }
            BleAction::SetVoiceEnhance(_) => {}
            BleAction::SetChannelTrim { idx, val } => {
                let v = if idx == 8 { val.clamp(0, 2) } else { val.clamp(-5, 5) };
                let _ = write_pkt(w_ch, &build_indexed_frame(CMD_CHANNEL_TRIM, idx, v, 0x01));
                thread::sleep(Duration::from_millis(65));
            }
            BleAction::SetAllChannels(trims) => {
                for (idx, val) in trims.to_indexed_pairs() {
                    let _ = write_pkt(w_ch, &build_indexed_frame(CMD_CHANNEL_TRIM, idx, val, 0x01));
                    thread::sleep(Duration::from_millis(45));
                }
            }
        }
    }

    fn open_f500_service(
        addr: u64,
        allow_uncached: bool,
    ) -> Result<(u64, String, BleSessionGuard), String> {
        let dev = await_op(
            BluetoothLEDevice::FromBluetoothAddressAsync(addr).map_err(|e| e.to_string())?,
            1800,
            "连接设备",
        )?;
        let mut session = BleSessionGuard { svc: None, dev: Some(dev) };
        let d_ref = session.dev.as_ref().unwrap();
        let ble_name = d_ref.Name().map(|h| h.to_string_lossy()).unwrap_or_default();
        let cached_svc = d_ref
            .GetGattServicesForUuidWithCacheModeAsync(SERVICE_F500, BluetoothCacheMode::Cached)
            .ok()
            .and_then(|op| await_op(op, 1600, "读取缓存F500服务").ok())
            .and_then(|res| res.Services().ok())
            .and_then(|svcs| if svcs.Size().unwrap_or(0) > 0 { svcs.GetAt(0).ok() } else { None });
        if let Some(svc) = cached_svc {
            session.svc = Some(svc);
            return Ok((addr, ble_name, session));
        }
        if !allow_uncached {
            return Err("cached GATT connect timed out".into());
        }
        let svc_res = await_op(
            d_ref
                .GetGattServicesForUuidWithCacheModeAsync(SERVICE_F500, BluetoothCacheMode::Uncached)
                .map_err(|e| e.to_string())?,
            3600,
            "发现F500服务",
        )?;
        let services = svc_res.Services().map_err(|e| e.to_string())?;
        if services.Size().unwrap_or(0) == 0 {
            return Err("无法打开回音壁 BLE F500 服务（请先划掉手机 TCL Home App 后台释放蓝牙连接）".into());
        }
        session.svc = Some(services.GetAt(0).map_err(|e| e.to_string())?);
        Ok((addr, ble_name, session))
    }

    pub fn run_transaction(
        hint_addr: Option<u64>,
        actions: &[BleAction],
    ) -> Result<BleHardwareStatus, String> {
        let lock = BLE_TX_LOCK.get_or_init(|| Mutex::new(()));
        let lock_deadline = std::time::Instant::now() + Duration::from_millis(1800);
        let _guard = loop {
            match lock.try_lock() {
                Ok(g) => break g,
                Err(std::sync::TryLockError::Poisoned(e)) => break e.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    if std::time::Instant::now() >= lock_deadline {
                        return Err("回音壁蓝牙 BLE 通道正忙，请稍后重试".into());
                    }
                    thread::sleep(Duration::from_millis(25));
                }
            }
        };

        let first_addr = match hint_addr.or_else(cached_ble_addr) {
            Some(a) if a != 0 => a,
            _ => scan_tcl_ble_addr(1800)?.0,
        };

        // Fast path: Cached connect (~300ms when BLE is free). If that times out, scan 1.5s first
        // to check whether Q95K is advertising (if phone TCL Home holds BLE, Q95K stops advertising).
        let (addr, ble_name, session) = match open_f500_service(first_addr, false) {
            Ok(ok) => {
                set_cached_ble_addr(ok.0);
                ok
            }
            Err(_) => {
                CACHED_BLE_ADDR.store(0, Ordering::Relaxed);
                let (fresh, _) = scan_tcl_ble_addr(1500).map_err(|_| {
                    "回音壁蓝牙 BLE 当前正被手机 TCL Home App 占用（请划掉手机 TCL Home 后台或关闭手机蓝牙后再点一次）".to_string()
                })?;
                let ok = open_f500_service(fresh, true)?;
                set_cached_ble_addr(ok.0);
                ok
            }
        };

        let svc = session.svc.as_ref().unwrap();
        let chars = match svc
            .GetCharacteristicsWithCacheModeAsync(BluetoothCacheMode::Cached)
            .ok()
            .and_then(|op| await_op(op, 1500, "读取缓存特征值").ok())
            .and_then(|r| r.Characteristics().ok())
            .filter(|c| c.Size().unwrap_or(0) >= 2)
        {
            Some(c) => c,
            None => await_op(
                svc.GetCharacteristicsWithCacheModeAsync(BluetoothCacheMode::Uncached)
                    .map_err(|e| e.to_string())?,
                3000,
                "读取特征值",
            )?
            .Characteristics()
            .map_err(|e| e.to_string())?,
        };

        let (mut write_ch, mut notify_ch) = (None, None);
        for i in 0..chars.Size().unwrap_or(0) {
            if let Ok(c) = chars.GetAt(i) {
                if let Ok(u) = c.Uuid() {
                    if u == WRITE_UUID {
                        write_ch = Some(c);
                    } else if u == NOTIFY_UUID {
                        notify_ch = Some(c);
                    }
                }
            }
        }
        let (Some(w_ch), Some(n_ch)) = (write_ch, notify_ch) else {
            return Err("回音壁 BLE 特征值缺失".into());
        };

        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let handler = TypedEventHandler::<GattCharacteristic, GattValueChangedEventArgs>::new(
            move |_, args| {
                if let Some(a) = args.as_ref() {
                    if let Ok(buf) = a.CharacteristicValue() {
                        if let Ok(reader) = DataReader::FromBuffer(&buf) {
                            let len = reader.UnconsumedBufferLength().unwrap_or(0) as usize;
                            let mut bytes = vec![0u8; len];
                            if reader.ReadBytes(&mut bytes).is_ok() {
                                let _ = tx.send(bytes);
                            }
                        }
                    }
                }
                Ok(())
            },
        );
        let token = n_ch.ValueChanged(&handler).map_err(|e| e.to_string())?;
        if let Ok(op) = n_ch.WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue::Notify,
        ) {
            let _ = await_op(op, 900, "订阅通知");
        }

        let mut status = BleHardwareStatus {
            reachable: true,
            ble_addr_hex: format!("{addr:012X}"),
            ble_name,
            ..BleHardwareStatus::default()
        };

        let _ = write_pkt(&w_ch, &build_frame(CMD_STATUS, 0, 0x05));
        drain_packets(&rx, 450, true, &mut status);

        for act in actions {
            apply_single_action(&w_ch, &status, act);
        }

        let _ = write_pkt(&w_ch, &build_frame(CMD_STATUS, 0, 0x05));
        let _ = write_pkt(&w_ch, &build_frame(CMD_GET_CHANNELS, 0, 0x01));
        let _ = write_pkt(&w_ch, &build_frame(CMD_GET_EQ7, 0, 0x01));
        let _ = write_pkt(&w_ch, &build_frame(CMD_FW_VERSION, 0, 0x01));
        drain_packets(&rx, 280, false, &mut status);

        if let Ok(op) = n_ch.WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue::None,
        ) {
            let _ = await_op(op, 500, "取消订阅");
        }
        let _ = n_ch.RemoveValueChanged(token);
        drop(session);
        Ok(status)
    }
    pub fn run_transaction_bounded(
        hint_addr: Option<u64>,
        actions: Vec<BleAction>,
        timeout_ms: u64,
    ) -> Result<BleHardwareStatus, String> {
        // Execute WinRT BLE on a dedicated MTA worker thread so STA UI message pump never blocks.
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("diy-ble-mta".into())
            .spawn(move || {
                let _ = tx.send(run_transaction(hint_addr, &actions));
            })
            .map_err(|e| format!("spawn BLE worker failed: {e}"))?;
        rx.recv_timeout(Duration::from_millis(timeout_ms))
            .map_err(|_| format!("回音壁蓝牙 BLE 响应超时 ({timeout_ms}ms)"))?
    }
}

pub fn query_ble_status(hint_addr: Option<u64>) -> Result<BleHardwareStatus, String> {
    #[cfg(windows)]
    {
        win_impl::run_transaction_bounded(hint_addr, Vec::new(), 8500)
    }
    #[cfg(not(windows))]
    {
        let _ = hint_addr;
        Err("BLE hardware control is only supported on Windows".into())
    }
}

pub fn execute_ble_actions(
    hint_addr: Option<u64>,
    actions: &[BleAction],
) -> Result<BleHardwareStatus, String> {
    #[cfg(windows)]
    {
        win_impl::run_transaction_bounded(hint_addr, actions.to_vec(), 9500)
    }
    #[cfg(not(windows))]
    {
        let _ = (hint_addr, actions);
        Err("BLE hardware control is only supported on Windows".into())
    }
}
