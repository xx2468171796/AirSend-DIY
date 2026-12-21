//! TCL Q95K / Q-series / S-series BLE RC packet protocol & data types (`tcl_ble_proto.rs`).

use serde::{Deserialize, Serialize};

pub const CMD_STATUS: u8 = 0x01;
pub const CMD_NIGHT_MODE: u8 = 0x02;
pub const CMD_VOICE_ENHANCE: u8 = 0x04;
pub const CMD_SOUND_MODE: u8 = 0x05;
pub const CMD_POWER_TOGGLE: u8 = 0x06;
pub const CMD_MUTE: u8 = 0x0E;
pub const CMD_INPUT: u8 = 0x0F;
pub const CMD_TONE_LEVEL: u8 = 0x11;
pub const CMD_FW_VERSION: u8 = 0x18;
pub const CMD_CHANNEL_TRIM: u8 = 0x26;
pub const CMD_GET_EQ7: u8 = 0x29;
pub const CMD_GET_CHANNELS: u8 = 0x2A;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct BleChannelTrims {
    pub front: i8,
    pub center: i8,
    pub subwoofer: i8,
    pub rear: i8,
    pub side: i8,
    pub wide: i8,
    #[serde(alias = "frontTop")]
    pub front_top: i8,
    pub height: i8,
    #[serde(alias = "surroundState")]
    pub surround_state: u8,
}

impl BleChannelTrims {
    pub fn clamped(self) -> Self {
        Self {
            front: self.front.clamp(-5, 5),
            center: self.center.clamp(-5, 5),
            subwoofer: self.subwoofer.clamp(-5, 5),
            rear: self.rear.clamp(-5, 5),
            side: self.side.clamp(-5, 5),
            wide: self.wide.clamp(-5, 5),
            front_top: self.front_top.clamp(-5, 5),
            height: self.height.clamp(-5, 5),
            surround_state: self.surround_state.min(2),
        }
    }

    pub fn to_indexed_pairs(self) -> [(u8, i8); 9] {
        let c = self.clamped();
        [
            (0, c.center),
            (1, c.front_top),
            (2, c.side),
            (3, c.wide),
            (4, c.rear),
            (5, c.height),
            (6, c.subwoofer),
            (7, c.front),
            (8, c.surround_state as i8),
        ]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct BleEq7Band {
    #[serde(alias = "60Hz")]
    pub hz_60: i8,
    #[serde(alias = "150Hz")]
    pub hz_150: i8,
    #[serde(alias = "500Hz")]
    pub hz_500: i8,
    #[serde(alias = "1K")]
    pub hz_1k: i8,
    #[serde(alias = "2K")]
    pub hz_2k: i8,
    #[serde(alias = "4K")]
    pub hz_4k: i8,
    #[serde(alias = "8K")]
    pub hz_8k: i8,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BleHardwareStatus {
    pub reachable: bool,
    #[serde(default)]
    pub status_valid: bool,
    pub ble_addr_hex: String,
    pub ble_name: String,
    pub firmware_info: String,
    pub power_on: bool,
    pub muted: bool,
    pub input_code: u8,
    pub input_key: String,
    pub input_label: String,
    pub sound_mode_code: u8,
    pub sound_mode_key: String,
    pub sound_mode_label: String,
    pub tone_level: i8,
    pub night_mode: bool,
    pub voice_enhance: bool,
    pub channels: BleChannelTrims,
    pub eq_7band: Option<BleEq7Band>,
}

#[derive(Debug, Clone)]
pub enum BleAction {
    SetPower(bool),
    SetMute(bool),
    SetInput(u8),
    SetSoundMode(u8),
    SetToneLevel(i8),
    SetNightMode(bool),
    SetVoiceEnhance(bool),
    SetChannelTrim { idx: u8, val: i8 },
    SetAllChannels(BleChannelTrims),
}

pub fn build_frame(cmd: u8, val: u8, ftype: u8) -> [u8; 14] {
    build_indexed_frame(cmd, 0, val as i8, ftype)
}

pub fn build_indexed_frame(cmd: u8, idx: u8, val: i8, ftype: u8) -> [u8; 14] {
    let body = [0x00, 0x06, 0x00, cmd, idx, val as u8, 0x00, 0x00];
    let checksum = (body.iter().map(|&b| u16::from(b)).sum::<u16>() & 0xFF) as u8;
    let mut out = [0u8; 14];
    out[0] = 0x52;
    out[1] = 0x43;
    out[2] = 0x01;
    out[3] = ftype;
    out[4] = 0x00;
    out[5] = checksum;
    out[6..14].copy_from_slice(&body);
    out
}

pub fn input_meta(code: u8) -> (&'static str, &'static str) {
    match code {
        1 => ("earc", "电视 HDMI eARC"),
        2 => ("optical", "光纤 (Optical)"),
        4 => ("usb", "USB 存储"),
        5 => ("bt", "蓝牙音频 (BT)"),
        6 => ("hdmi1", "HDMI IN 1"),
        7 => ("hdmi2", "HDMI IN 2"),
        8 => ("wifi", "电脑 Wi-Fi (AirPlay)"),
        _ => ("unknown", "未知音源"),
    }
}

pub fn parse_input_code(raw: &str) -> Option<u8> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "earc" | "arc" | "tv" => Some(1),
        "2" | "opt" | "optical" => Some(2),
        "4" | "usb" => Some(4),
        "5" | "bt" | "bluetooth" => Some(5),
        "6" | "hdmi" | "hdmi1" => Some(6),
        "7" | "hdmi2" => Some(7),
        _ => None,
    }
}

pub fn sound_mode_meta(code: u8) -> (&'static str, &'static str) {
    match code {
        0 => ("standard", "标准直通 (Standard)"),
        1 => ("voice", "清晰人声 (Voice)"),
        2 => ("music", "原厂音乐 (Music)"),
        3 => ("movie", "影院全景 (Movie)"),
        4 => ("game", "游戏竞技 (Game)"),
        5 => ("sports", "体育现场 (Sports)"),
        6 => ("custom", "自定义声场 (Custom)"),
        _ => ("standard", "标准直通 (Standard)"),
    }
}

pub fn parse_sound_mode(raw: &str) -> Option<u8> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "0" | "standard" | "direct" | "flat" => Some(0),
        "1" | "voice" | "dialog" => Some(1),
        "2" | "music" => Some(2),
        "3" | "movie" | "cinema" => Some(3),
        "4" | "game" => Some(4),
        "5" | "sports" | "sport" => Some(5),
        "6" | "custom" => Some(6),
        _ => None,
    }
}

pub fn channel_idx_by_name(name: &str) -> Option<u8> {
    match name.trim().to_ascii_lowercase().as_str() {
        "center" | "c" => Some(0),
        "front_top" | "fronttop" => Some(1),
        "side" => Some(2),
        "wide" => Some(3),
        "rear" | "surround" => Some(4),
        "height" | "rear_top" => Some(5),
        "subwoofer" | "sub" => Some(6),
        "front" | "fl_fr" => Some(7),
        "surround_state" | "surroundstate" | "upmix" => Some(8),
        _ => None,
    }
}

pub fn parse_status_199(pkt: &[u8], status: &mut BleHardwareStatus) -> bool {
    if pkt.len() < 26 || pkt[0] != 0x52 || pkt[1] != 0x43 || pkt[3] != 0x05 {
        return false;
    }
    status.status_valid = true;
    status.power_on = pkt[14] == 1;
    status.muted = pkt[22] != 0;
    status.input_code = pkt[23];
    let (ik, il) = input_meta(status.input_code);
    status.input_key = ik.into();
    status.input_label = il.into();
    status.sound_mode_code = pkt[13];
    let (mk, ml) = sound_mode_meta(status.sound_mode_code);
    status.sound_mode_key = mk.into();
    status.sound_mode_label = ml.into();
    status.tone_level = (pkt[25] as i16 - 6).clamp(-5, 5) as i8;
    status.night_mode = pkt[10] != 0;
    status.voice_enhance = pkt[12] != 0;
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_checksum_and_json_channel_parsing_match_hardware() {
        let status_q = build_frame(CMD_STATUS, 0, 0x05);
        assert_eq!(
            status_q,
            [0x52, 0x43, 0x01, 0x05, 0x00, 0x07, 0x00, 0x06, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]
        );
        let pwr = build_frame(CMD_POWER_TOGGLE, 0, 0x01);
        assert_eq!(
            pwr,
            [0x52, 0x43, 0x01, 0x01, 0x00, 0x0C, 0x00, 0x06, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00]
        );
        let raw_2a = r#"{"center":1,"frontTop":4,"side":1,"wide":1,"rear":4,"front":3,"surroundState":0,"height":3,"subwoofer":1}"#;
        let parsed: BleChannelTrims = serde_json::from_str(raw_2a).unwrap();
        assert_eq!(parsed.rear, 4);
        assert_eq!(parsed.front_top, 4);
        assert_eq!(parsed.subwoofer, 1);
    }
}
