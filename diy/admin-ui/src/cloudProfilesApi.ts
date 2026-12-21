import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./ipc";
import { previewState } from "./previewMock";
import type { DiyRoutingConfig, PcEqMode, SoftwareEqConfig } from "./types";

export interface BaoleiUserView {
  sub: string;
  username: string;
  display_name: string;
  groups: string[];
}

export interface SavedConfigProfile {
  id: string;
  name: string;
  note: string;
  machine_name: string;
  updated_unix_ms: number;
  synced_to_cloud: boolean;
  bundle: {
    routing: DiyRoutingConfig;
    airplay_latency_ms: number;
    takeover: {
      auto_takeover_bypass: boolean;
      flatten_hw_channels_on_pc: boolean;
      return_to_tv_on_stop: boolean;
      preferred_tv_input: number;
    };
  };
}

export interface ProfilesOverview {
  logged_in: boolean;
  hub_url: string;
  user: BaoleiUserView | null;
  cloud_version: number | null;
  last_cloud_sync_ms: number | null;
  machine_name: string;
  profiles: SavedConfigProfile[];
}

const mockCloud: ProfilesOverview = {
  logged_in: false,
  hub_url: "https://baolei.zygskins.cn",
  user: null,
  cloud_version: null,
  last_cloud_sync_ms: null,
  machine_name: "DESKTOP-PC",
  profiles: [],
};

async function diyCall<T>(action: string, payload?: unknown): Promise<T> {
  return invoke<T>("diy_dispatch", { action, payload: payload ?? null });
}

export const cloudProfilesApi = {
  async setPcEq(patch: {
    pc_eq_mode?: PcEqMode;
    pc_software_eq?: SoftwareEqConfig;
    preset?: string;
  }): Promise<DiyRoutingConfig> {
    if (!isTauriRuntime()) {
      previewState.diyConfig = {
        ...previewState.diyConfig,
        ...(patch.pc_eq_mode ? { pc_eq_mode: patch.pc_eq_mode } : {}),
        ...(patch.pc_software_eq ? { pc_software_eq: patch.pc_software_eq } : {}),
      };
      return previewState.diyConfig;
    }
    const res = await diyCall<{ config: DiyRoutingConfig }>("set_pc_eq", patch);
    return res.config;
  },

  async getOverview(): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("profiles_overview");
  },

  async saveLocal(name: string, note: string, overwriteId?: string): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("profile_save_local", {
      name,
      note,
      overwrite_id: overwriteId ?? null,
    });
  },

  async applyProfile(id: string): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("profile_apply", { id });
  },

  async deleteProfile(id: string, alsoCloud = true): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("profile_delete", { id, also_cloud: alsoCloud });
  },

  async exportJson(id?: string): Promise<string> {
    if (!isTauriRuntime()) return JSON.stringify(previewState.diyConfig, null, 2);
    const res = await diyCall<{ json: string }>("profile_export_json", id ? { id } : {});
    return res.json;
  },

  async importJson(rawJson: string, applyNow = true): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("profile_import_json", {
      json: rawJson,
      apply_now: applyNow,
    });
  },

  async startBaoleiLogin(hubUrl?: string): Promise<{ authorize_url: string }> {
    if (!isTauriRuntime()) return { authorize_url: "https://baolei.zygskins.cn" };
    return diyCall<{ authorize_url: string }>("baolei_login_start", { hub_url: hubUrl });
  },

  async logoutBaolei(): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("baolei_logout");
  },

  async syncCloud(): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("baolei_sync");
  },

  async pushCurrentToCloud(name: string, note: string, overwriteId?: string): Promise<ProfilesOverview> {
    if (!isTauriRuntime()) return mockCloud;
    return diyCall<ProfilesOverview>("baolei_push_current", {
      name,
      note,
      overwrite_id: overwriteId ?? null,
    });
  },

  async subscribe(onUpdate: () => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const un: UnlistenFn = await listen("diy://cloud-updated", () => onUpdate());
    return () => un();
  },
};
