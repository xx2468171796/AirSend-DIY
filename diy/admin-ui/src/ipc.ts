import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PREVIEW_PRESETS, applyPreviewSoundbarCommand, previewState } from "./previewMock";
import type {
  AudioEndpoint,
  AudioOptions,
  Device,
  DiyRoutingConfig,
  DiyState,
  PersistedDevice,
  ReceiverPreferences,
  RunningAudioApp,
  SoundbarCommandPayload,
  SoundbarStatus,
  StreamingInfo,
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
  }): Promise<StreamingInfo> {
    if (!isTauriRuntime()) {
      const info = { ip: args.ip, port: args.port, name: args.name };
      previewState.activeStreams = [info];
      return info;
    }
    return invoke<StreamingInfo>("start_streaming", {
      deviceId: args.deviceId,
      ip: args.ip,
      port: args.port,
      name: args.name,
      volume: args.volume,
      latencyMs: args.latencyMs,
    });
  },

  async stopStreaming(): Promise<void> {
    if (!isTauriRuntime()) {
      previewState.activeStreams = [];
      return;
    }
    await invoke("stop_streaming");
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
    return (await invoke<number | null>("get_volume")) ?? 1.0;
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
    return (await invoke<number | null>("get_latency")) ?? 100;
  },

  async confirmLatency(latencyMs: number): Promise<boolean> {
    if (!isTauriRuntime()) {
      previewState.latencyMs = latencyMs;
      return previewState.activeStreams.length > 0;
    }
    return invoke<boolean>("confirm_latency", { latencyMs });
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
      return { volume: 1.0, latency_ms: previewState.latencyMs, reconnect: true };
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
    if (!isTauriRuntime()) {
      return { ip: "192.168.5.109", port: 7000, name: "TCL Q95K-4953" };
    }
    return invoke<PersistedDevice | null>("get_last_device");
  },

  async getDiyState(): Promise<DiyState> {
    if (!isTauriRuntime()) {
      return {
        config: { ...previewState.diyConfig },
        running_apps: [...previewState.runningApps],
        latency_presets: PREVIEW_PRESETS,
        default_latency_ms: 100,
        min_latency_ms: 30,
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
  async isMaximized(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return getCurrentWindow().isMaximized();
  },
  async minimize(): Promise<void> {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().minimize();
  },
  async toggleMaximize(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return win.isMaximized();
  },
  async hideToTray(): Promise<void> {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().hide();
  },
  async startDragging(): Promise<void> {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().startDragging();
  },
};
