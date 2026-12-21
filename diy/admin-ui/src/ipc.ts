import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PREVIEW_PRESETS, PREVIEW_TUNING_PRESETS, applyPreviewSoundbarCommand, previewState } from "./previewMock";
import type {
  AudioEndpoint, AudioOptions, CalibrationReport, Device, DiyRoutingConfig, DiyState,
  PcAudioState, PersistedDevice, ReceiverPreferences, RunningAudioApp, SessionStatus,
  SoftwareEqConfig, SoundbarCommandPayload, SoundbarStatus, StreamingInfo,
} from "./types";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

export const backend = {
  async startDiscovery(
    onFound: (device: Device) => void,
    onRemoved: (deviceId: string) => void,
  ): Promise<() => void> {
    if (!isTauriRuntime()) {
      for (const dev of previewState.devices) onFound(dev);
      return () => {};
    }
    const unFound: UnlistenFn = await listen<Device>("airplay://device", (e) => onFound(e.payload));
    const unRem: UnlistenFn = await listen<string>("airplay://device-removed", (e) =>
      onRemoved(e.payload),
    );
    await invoke("start_discovery_stream");
    return () => {
      unFound();
      unRem();
    };
  },

  async subscribeEvents(handlers: {
    onAirPlayError: (payload: { generation: number; code: string }) => void;
    onSession: (payload: { generation: number; code: string }) => void;
    onRoutingChanged: () => void;
    onSoundbarUpdated: (status: SoundbarStatus) => void;
  }): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const u1 = await listen<{ generation: number; code: string }>("airplay://error", (e) =>
      handlers.onAirPlayError(e.payload),
    );
    const u2 = await listen<{ generation: number; code: string }>("airplay://session", (e) =>
      handlers.onSession(e.payload),
    );
    const u3 = await listen("diy://routing-changed", () => handlers.onRoutingChanged());
    const u4 = await listen<SoundbarStatus>("diy://soundbar-updated", (e) =>
      handlers.onSoundbarUpdated(e.payload),
    );
    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  },

  async listStreaming(): Promise<StreamingInfo[]> {
    if (!isTauriRuntime()) return [...previewState.activeStreams];
    return invoke<StreamingInfo[]>("list_streaming");
  },

  async startStreaming(args: {
    deviceId: string | null;
    ip: string;
    port: number;
    name: string;
    volume: number;
    latencyMs: number;
    append?: boolean;
  }): Promise<StreamingInfo> {
    if (!isTauriRuntime()) {
      const info = { ip: args.ip, port: args.port, name: args.name };
      previewState.activeStreams = args.append
        ? [...previewState.activeStreams.filter((s) => s.ip !== args.ip), info]
        : [info];
      return info;
    }
    const cmd = args.append ? "add_streaming" : "start_streaming";
    return invoke<StreamingInfo>(cmd, {
      deviceId: args.deviceId,
      ip: args.ip,
      port: args.port,
      name: args.name,
      volume: args.volume,
      latencyMs: args.latencyMs,
    });
  },

  async startGroupStreaming(args: {
    deviceIds: string[];
    stereoPair: boolean;
    latencyMs: number;
  }): Promise<StreamingInfo[]> {
    if (!isTauriRuntime()) return [...previewState.activeStreams];
    return invoke<StreamingInfo[]>("start_group_streaming", args);
  },

  async stopStreaming(): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.activeStreams = [];
      return;
    }
    await invoke("stop_streaming");
  },

  async removeStreaming(ip: string, port: number): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.activeStreams = previewState.activeStreams.filter(
        (s) => !(s.ip === ip && s.port === port),
      );
      return;
    }
    await invoke("remove_streaming", { ip, port });
  },

  async addManualDevice(ip: string, port: number | null, name: string | null): Promise<Device> {
    if (!isTauriRuntime()) {
      const dev: Device = {
        id: `manual:${ip}:${port ?? 7000}`,
        hardware_id: null,
        name: name || `手动音箱 (${ip})`,
        host: ip,
        addresses: [ip],
        port: port ?? 7000,
        kind: "otherairplay",
        model: "AirPlay 2 音箱",
        features: null,
        supports_airplay2: true,
        available: true,
        manual: true,
      };
      previewState.devices = [...previewState.devices, dev];
      return dev;
    }
    return invoke<Device>("add_manual_device", { ip, port, name });
  },

  async getVolume(): Promise<number> {
    if (!isTauriRuntime()) return previewState.volume;
    return (await invoke<number | null>("get_volume")) ?? 0.0631;
  },

  async setStreamVolume(volume: number, streaming: boolean): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.volume = volume;
      return;
    }
    await invoke("save_volume", { volume });
    if (streaming) await invoke("set_stream_volume", { volume });
  },

  async getLatency(): Promise<number> {
    if (!isTauriRuntime()) return previewState.latencyMs;
    return (await invoke<number | null>("get_latency")) ?? 320;
  },

  async confirmLatency(latencyMs: number): Promise<boolean> {
    if (!isTauriRuntime()) {
      previewState.latencyMs = latencyMs;
      return previewState.activeStreams.length > 0;
    }
    return invoke<boolean>("confirm_latency", { latencyMs });
  },

  async getMultiDevice(): Promise<boolean> {
    if (!isTauriRuntime()) return previewState.multiDevice;
    return invoke<boolean>("get_multi_device");
  },

  async saveMultiDevice(enabled: boolean): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.multiDevice = enabled;
      return;
    }
    await invoke("save_multi_device", { enabled });
  },

  async getLocalBuffer(): Promise<boolean> {
    if (!isTauriRuntime()) return previewState.localBuffer;
    return invoke<boolean>("get_experimental_local_buffer");
  },

  async saveLocalBuffer(enabled: boolean): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.localBuffer = enabled;
      previewState.diyConfig = { ...previewState.diyConfig, ultra_low_local_buffer: enabled };
      return;
    }
    await invoke("save_experimental_local_buffer", { enabled });
  },

  async listAudioOutputs(): Promise<AudioEndpoint[]> {
    if (!isTauriRuntime()) return [...previewState.audioEndpoints];
    return invoke<AudioEndpoint[]>("list_audio_outputs");
  },

  async getAudioOptions(): Promise<AudioOptions> {
    if (!isTauriRuntime()) return { ...previewState.audioOptions };
    return invoke<AudioOptions>("get_audio_options");
  },

  async saveAudioOptions(options: AudioOptions): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.audioOptions = { ...options };
      return;
    }
    await invoke("save_audio_options", { options });
  },

  async getReceiverPreferences(receiverId: string): Promise<ReceiverPreferences> {
    if (!isTauriRuntime()) {
      return { volume: previewState.volume, latency_ms: previewState.latencyMs, reconnect: true };
    }
    return invoke<ReceiverPreferences>("get_receiver_preferences", { receiverId });
  },

  async patchReceiverPreferences(
    receiverId: string,
    patch: Partial<ReceiverPreferences>,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("patch_receiver_preferences", { receiverId, patch });
  },

  async saveLastDevice(device: PersistedDevice): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke("save_last_device", { ip: device.ip, port: device.port, name: device.name });
  },

  async getLastDevice(): Promise<PersistedDevice | null> {
    if (!isTauriRuntime()) return { ip: "192.168.5.109", port: 7000, name: "TCL Q95K-4953" };
    return invoke<PersistedDevice | null>("get_last_device");
  },

  async getSessionStatus(): Promise<SessionStatus> {
    if (!isTauriRuntime()) {
      return {
        generation: 1,
        mute_status: previewState.diyConfig.local_output === "soundbar_only" ? "muted" : "inactive",
        group_mode: previewState.activeStreams.length > 1,
      };
    }
    return invoke<SessionStatus>("get_session_status");
  },

  async exportDiagnostics(): Promise<string> {
    if (!isTauriRuntime()) {
      return JSON.stringify(
        {
          receiver: "TCL Q95K-4953 (192.168.5.109:7000)",
          target_latency_ms: previewState.latencyMs,
          sync_delay_ms: previewState.diyConfig.sync_delay_ms,
          eq_preset: previewState.diyConfig.software_eq.preset,
          encoder_underruns: 0,
        },
        null,
        2,
      );
    }
    return invoke<string>("export_audio_diagnostics");
  },

  async getDiyState(): Promise<DiyState> {
    if (!isTauriRuntime()) {
      return {
        config: { ...previewState.diyConfig },
        running_apps: [...previewState.runningApps],
        latency_presets: PREVIEW_PRESETS,
        tuning_presets: PREVIEW_TUNING_PRESETS,
        pc_audio: { ...previewState.pcAudio },
        microphones: [...previewState.microphones],
        metronome_active: previewState.metronomeActive,
        default_latency_ms: 320,
        min_latency_ms: 250,
      };
    }
    return invoke<DiyState>("diy_dispatch", { action: "get_state", payload: null });
  },

  async listRunningApps(): Promise<RunningAudioApp[]> {
    if (!isTauriRuntime()) return [...previewState.runningApps];
    const res = await invoke<{ running_apps: RunningAudioApp[] }>("diy_dispatch", {
      action: "list_apps",
      payload: null,
    });
    return res.running_apps;
  },

  async saveRouting(config: DiyRoutingConfig): Promise<DiyRoutingConfig> {
    if (!isTauriRuntime()) {
      previewState.diyConfig = { ...config };
      previewState.pcAudio = {
        ...previewState.pcAudio,
        muted: config.local_output === "soundbar_only",
      };
      return previewState.diyConfig;
    }
    const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
      action: "set_routing",
      payload: config,
    });
    return res.config;
  },

  async quickMode(mode: DiyRoutingConfig["mode"], ensureExe?: string): Promise<DiyRoutingConfig> {
    if (!isTauriRuntime()) {
      previewState.diyConfig = { ...previewState.diyConfig, mode };
      return previewState.diyConfig;
    }
    const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
      action: "quick_mode",
      payload: { mode, ensure_exe: ensureExe ?? null },
    });
    return res.config;
  },

  async getPcAudio(): Promise<PcAudioState> {
    if (!isTauriRuntime()) return { ...previewState.pcAudio };
    const res = await invoke<{ pc_audio: PcAudioState }>("diy_dispatch", {
      action: "pc_audio_get",
      payload: null,
    });
    return res.pc_audio;
  },

  async setPcAudio(patch: {
    volume_pct?: number;
    muted?: boolean;
    device_id?: string | null;
  }): Promise<PcAudioState> {
    if (!isTauriRuntime()) {
      if (typeof patch.volume_pct === "number") previewState.pcAudio.volume_pct = patch.volume_pct;
      if (typeof patch.muted === "boolean") {
        previewState.pcAudio.muted = patch.muted;
        previewState.diyConfig.local_output = patch.muted ? "soundbar_only" : "sync";
      }
      return { ...previewState.pcAudio };
    }
    const res = await invoke<{ pc_audio: PcAudioState }>("diy_dispatch", {
      action: "pc_audio_set",
      payload: patch,
    });
    return res.pc_audio;
  },

  async saveSoftwareEq(eq: SoftwareEqConfig): Promise<DiyRoutingConfig> {
    if (!isTauriRuntime()) {
      previewState.diyConfig = { ...previewState.diyConfig, software_eq: { ...eq } };
      return previewState.diyConfig;
    }
    const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
      action: "set_eq",
      payload: eq,
    });
    return res.config;
  },

  async applyTuningPreset(preset: string): Promise<{ config: DiyRoutingConfig }> {
    if (!isTauriRuntime()) {
      const found = PREVIEW_TUNING_PRESETS.find((p) => p.id === preset) ?? PREVIEW_TUNING_PRESETS[0]!;
      previewState.diyConfig = {
        ...previewState.diyConfig,
        software_eq: {
          ...previewState.diyConfig.software_eq,
          enabled: true,
          preset: found.id,
          preamp_db: found.preamp_db,
          bands_db: [...found.bands_db] as [number, number, number, number, number],
          bass_db: found.bass_db,
          treble_db: found.treble_db,
          stereo_width: found.stereo_width,
          loudness: found.loudness,
        },
      };
      return { config: { ...previewState.diyConfig } };
    }
    return invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
      action: "apply_tuning_preset",
      payload: { preset },
    });
  },

  async setSyncDelay(args: {
    sync_delay_ms?: number;
    airplay_latency_ms?: number;
    auto_sync_track?: boolean;
    calibration_mic_id?: string | null;
  }): Promise<DiyRoutingConfig> {
    if (!isTauriRuntime()) {
      if (typeof args.sync_delay_ms === "number") previewState.diyConfig.sync_delay_ms = args.sync_delay_ms;
      if (typeof args.auto_sync_track === "boolean") previewState.diyConfig.auto_sync_track = args.auto_sync_track;
      if (args.calibration_mic_id !== undefined) previewState.diyConfig.calibration_mic_id = args.calibration_mic_id;
      return { ...previewState.diyConfig };
    }
    const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
      action: "set_sync_delay",
      payload: args,
    });
    return res.config;
  },

  async autoCalibrateSync(args: {
    mic_id?: string | null;
    airplay_latency_ms?: number;
  }): Promise<{ config: DiyRoutingConfig; report: CalibrationReport }> {
    if (!isTauriRuntime()) {
      const report: CalibrationReport = {
        method: "mic_acoustic",
        sync_delay_ms: 228,
        sync_offset_ms: -92,
        pc_latency_ms: 138,
        soundbar_latency_ms: 366,
        snr: 14.8,
        mic_name: "麦克风 (XIBERIA K06S Wireless)",
        message: "麦克风实测声学校准成功（本机 138 ms，回音壁 366 ms，自动对齐补偿 228 ms）",
      };
      previewState.diyConfig = {
        ...previewState.diyConfig,
        local_output: "sync",
        sync_delay_ms: 228,
        sync_calibrated: true,
      };
      return { config: { ...previewState.diyConfig }, report };
    }
    return invoke<{ config: DiyRoutingConfig; report: CalibrationReport }>("diy_dispatch", {
      action: "auto_calibrate_sync",
      payload: args,
    });
  },

  async toggleSyncMetronome(enabled: boolean): Promise<boolean> {
    if (!isTauriRuntime()) {
      previewState.metronomeActive = enabled;
      return enabled;
    }
    const res = await invoke<{ metronome_active: boolean }>("diy_dispatch", {
      action: "toggle_sync_metronome",
      payload: { enabled },
    });
    return res.metronome_active;
  },

  async getSoundbarStatus(ip?: string): Promise<SoundbarStatus> {
    if (!isTauriRuntime()) {
      if (ip) previewState.soundbar = { ...previewState.soundbar, ip };
      return { ...previewState.soundbar };
    }
    return invoke<SoundbarStatus>("diy_dispatch", {
      action: "soundbar_status",
      payload: ip ? { ip } : null,
    });
  },

  async sendSoundbarCommand(payload: SoundbarCommandPayload): Promise<SoundbarStatus> {
    if (!isTauriRuntime()) return applyPreviewSoundbarCommand(payload);
    return invoke<SoundbarStatus>("diy_dispatch", { action: "soundbar_cmd", payload });
  },
};

export const desktopWindow = {
  isMaximized: async (): Promise<boolean> => (isTauriRuntime() ? getCurrentWindow().isMaximized() : false),
  minimize: async (): Promise<void> => { if (isTauriRuntime()) await getCurrentWindow().minimize(); },
  toggleMaximize: async (): Promise<boolean> => {
    if (!isTauriRuntime()) return false;
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return win.isMaximized();
  },
  hideToTray: async (): Promise<void> => { if (isTauriRuntime()) await getCurrentWindow().hide(); },
  quitApp: async (): Promise<void> => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().hide().catch(() => {});
    await Promise.race([
      (async () => {
        await invoke("stop_streaming").catch(() => {});
        await invoke("disconnect_device").catch(() => {});
      })(),
      new Promise<void>((resolve) => setTimeout(resolve, 380)),
    ]);
    await invoke("diy_dispatch", { action: "quit_app", payload: null }).catch(() => {});
  },
  startDragging: async (): Promise<void> => { if (isTauriRuntime()) await getCurrentWindow().startDragging(); },
};
