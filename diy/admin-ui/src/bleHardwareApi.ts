import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { backend, isTauriRuntime } from "./ipc";

export interface BleChannelTrims {
  front: number;
  center: number;
  subwoofer: number;
  rear: number;
  side: number;
  wide: number;
  front_top: number;
  height: number;
  surround_state: number;
}

export interface BleHardwareStatus {
  reachable: boolean;
  ble_addr_hex: string;
  ble_name: string;
  firmware_info: string;
  power_on: boolean;
  muted: boolean;
  input_code: number;
  input_key: string;
  input_label: string;
  sound_mode_code: number;
  sound_mode_key: string;
  sound_mode_label: string;
  tone_level: number;
  night_mode: boolean;
  voice_enhance: boolean;
  channels: BleChannelTrims;
}

export interface TvNativeSnapshot {
  wifi_volume: number;
  wifi_postprocessing: boolean;
  wifi_eq_enabled: boolean;
  wifi_loudness: boolean;
  ble_captured: boolean;
  ble_input_code: number;
  ble_sound_mode: number;
  ble_tone_level: number;
  ble_night_mode: boolean;
  ble_voice_enhance: boolean;
  ble_channels: BleChannelTrims;
}

export interface TakeoverStore {
  ble_addr: number | null;
  ble_name: string;
  auto_takeover_bypass: boolean;
  flatten_hw_channels_on_pc: boolean;
  return_to_tv_on_stop: boolean;
  preferred_tv_input: number;
  takeover_active: boolean;
  tv_snapshot: TvNativeSnapshot;
}

export interface TakeoverOverview {
  store: TakeoverStore;
  ble: BleHardwareStatus | null;
  ble_error: string | null;
}

const mockOverview: TakeoverOverview = {
  store: {
    ble_addr: 0xff6146154954,
    ble_name: "tcl_B14Q95K0_4954",
    auto_takeover_bypass: true,
    flatten_hw_channels_on_pc: true,
    return_to_tv_on_stop: true,
    preferred_tv_input: 1,
    takeover_active: true,
    tv_snapshot: {
      wifi_volume: 26,
      wifi_postprocessing: true,
      wifi_eq_enabled: true,
      wifi_loudness: false,
      ble_captured: true,
      ble_input_code: 1,
      ble_sound_mode: 3,
      ble_tone_level: 0,
      ble_night_mode: false,
      ble_voice_enhance: false,
      ble_channels: {
        front: 3,
        center: 1,
        subwoofer: 1,
        rear: 4,
        side: 1,
        wide: 1,
        front_top: 4,
        height: 3,
        surround_state: 1,
      },
    },
  },
  ble: {
    reachable: true,
    ble_addr_hex: "FF6146154954",
    ble_name: "tcl_B14Q95K0_4954",
    firmware_info: "DSP:047HDMI:021WL:032MCU:021REGION:CN",
    power_on: true,
    muted: false,
    input_code: 8,
    input_key: "wifi",
    input_label: "电脑 Wi-Fi (AirPlay)",
    sound_mode_code: 0,
    sound_mode_key: "standard",
    sound_mode_label: "标准直通 (Standard)",
    tone_level: 0,
    night_mode: false,
    voice_enhance: false,
    channels: {
      front: 0,
      center: 0,
      subwoofer: 0,
      rear: 0,
      side: 0,
      wide: 0,
      front_top: 0,
      height: 0,
      surround_state: 0,
    },
  },
  ble_error: null,
};

async function diyCall<T>(action: string, payload?: unknown): Promise<T> {
  return invoke<T>("diy_dispatch", { action, payload: payload ?? null });
}

export const INPUT_LABELS: Record<number, string> = {
  1: "电视 HDMI eARC",
  6: "HDMI IN 1",
  7: "HDMI IN 2",
  2: "光纤 Optical",
  5: "蓝牙音频",
  4: "USB 存储",
  8: "电脑 Wi-Fi (AirPlay)",
};

export const SOUND_MODE_LABELS: Record<number, string> = {
  0: "标准直通",
  3: "影院全景",
  2: "原厂音乐",
  1: "清晰人声",
  4: "游戏竞技",
  5: "体育现场",
  6: "自定义",
};

export type TakeoverSceneMode =
  | "pc_takeover"
  | "native_keep_input"
  | "tv_native"
  | "factory_reset";

export const bleHardwareApi = {
  async getOverview(refreshBle: boolean): Promise<TakeoverOverview> {
    if (!isTauriRuntime()) return mockOverview;
    return diyCall<TakeoverOverview>("takeover_status", { refresh_ble: refreshBle });
  },

  async updatePolicy(patch: Partial<TakeoverStore> & { tv_volume?: number }): Promise<TakeoverStore> {
    if (!isTauriRuntime()) {
      mockOverview.store = { ...mockOverview.store, ...patch };
      return mockOverview.store;
    }
    const res = await diyCall<{ store: TakeoverStore }>("takeover_policy", patch);
    return res.store;
  },

  async switchScene(scene: TakeoverSceneMode, streaming: boolean): Promise<TakeoverOverview> {
    if (scene === "tv_native" && streaming) {
      await backend.stopStreaming();
    }
    if (!isTauriRuntime()) {
      mockOverview.store.takeover_active = scene === "pc_takeover";
      if (scene === "native_keep_input") mockOverview.store.auto_takeover_bypass = false;
      return { ...mockOverview };
    }
    return diyCall<TakeoverOverview>("takeover_scene", {
      scene,
      switch_to_tv_input: scene === "tv_native" || (scene === "factory_reset" && !streaming),
    });
  },

  async sendHardwareCmd(patch: Record<string, unknown>): Promise<TakeoverOverview> {
    if (!isTauriRuntime()) return mockOverview;
    return diyCall<TakeoverOverview>("ble_hw_cmd", patch);
  },

  async subscribe(onUpdate: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const un: UnlistenFn = await listen("diy://takeover-updated", () => onUpdate());
    return () => un();
  },
};
