import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type RoutingMode = "system_all" | "selected_apps" | "exclude_apps";

export interface AppTarget {
  exe_name: string;
  display_name: string;
  last_path?: string;
}

export interface DiyRoutingConfig {
  mode: RoutingMode;
  selected_apps: AppTarget[];
  excluded_apps: AppTarget[];
  ultra_low_local_buffer: boolean;
  system_device_id: string | null;
}

export interface RunningAudioApp {
  exe_name: string;
  display_name: string;
  path: string;
  is_playing: boolean;
}

export interface LatencyPreset {
  id: string;
  label: string;
  latency_ms: number;
  description: string;
}

interface DiyStatePayload {
  config: DiyRoutingConfig;
  running_apps: RunningAudioApp[];
  latency_presets: LatencyPreset[];
}

export async function mountDiyRoutingUi(): Promise<void> {
  let state: DiyStatePayload;
  try {
    state = await invoke<DiyStatePayload>("diy_dispatch", { action: "get_state", payload: null });
  } catch (err) {
    console.warn("DIY backend unavailable in preview:", err);
    return;
  }

  let config: DiyRoutingConfig = state.config;
  let runningApps: RunningAudioApp[] = state.running_apps;
  const presets: LatencyPreset[] = state.latency_presets;

  // 1. Mount full multi-app & mode routing card at the top of Audio view
  const audioView = document.getElementById("view-audio");
  const fullCard = document.createElement("section");
  fullCard.className = "diy-card";
  audioView?.insertBefore(fullCard, audioView.children[1] ?? null);

  // 2. Mount 1-click live routing switcher right inside the right-side playback panel
  const playerPanel = document.getElementById("player");
  const quickBox = document.createElement("div");
  quickBox.className = "diy-quick-box";
  playerPanel?.appendChild(quickBox);

  // 3. Mount ultra-low latency preset buttons right above the latency slider
  const latencyControl = document.querySelector(".latency-control");
  const presetBar = document.createElement("div");
  presetBar.className = "diy-preset-row";
  latencyControl?.insertBefore(presetBar, latencyControl.children[1] ?? null);

  const latencySlider = document.getElementById("latency") as HTMLInputElement | null;
  const latencyConfirm = document.getElementById("latency-confirm") as HTMLButtonElement | null;

  async function applyConfig(next: DiyRoutingConfig) {
    const res = await invoke<{ config: DiyRoutingConfig }>("diy_dispatch", {
      action: "set_routing",
      payload: next,
    });
    config = res.config;
    renderAll();
  }

  async function refreshRunningApps() {
    const res = await invoke<{ running_apps: RunningAudioApp[] }>("diy_dispatch", {
      action: "list_apps",
      payload: null,
    });
    runningApps = res.running_apps;
    renderAll();
  }

  function mergedCandidates(targets: AppTarget[]): Array<{ exe_name: string; display_name: string; is_playing: boolean; checked: boolean; path?: string }> {
    const map = new Map<string, { exe_name: string; display_name: string; is_playing: boolean; checked: boolean; path?: string }>();
    for (const t of targets) {
      map.set(t.exe_name, {
        exe_name: t.exe_name,
        display_name: t.display_name,
        is_playing: false,
        checked: true,
        path: t.last_path,
      });
    }
    for (const app of runningApps) {
      const existing = map.get(app.exe_name);
      if (existing) {
        existing.is_playing = app.is_playing;
        existing.path = app.path;
      } else {
        map.set(app.exe_name, {
          exe_name: app.exe_name,
          display_name: app.display_name,
          is_playing: app.is_playing,
          checked: false,
          path: app.path,
        });
      }
    }
    return [...map.values()].sort(
      (a, b) => Number(b.checked) - Number(a.checked) || Number(b.is_playing) - Number(a.is_playing) || a.display_name.localeCompare(b.display_name)
    );
  }

  function modeSummary(cfg: DiyRoutingConfig): string {
    if (cfg.mode === "system_all") return "正在捕获整机全部声音";
    if (cfg.mode === "selected_apps") {
      const names = cfg.selected_apps.map((a) => a.display_name).join(" + ");
      return names ? `仅投送：${names}` : "仅已选软件（请至少勾选 1 个）";
    }
    const ex = cfg.excluded_apps.map((a) => a.display_name).join("、");
    return ex ? `整机声音（已屏蔽：${ex}）` : "整机全部声音";
  }

  function renderPresets() {
    presetBar.replaceChildren();
    const curVal = Number(latencySlider?.value ?? 80);
    for (const p of presets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `diy-preset-btn${curVal === p.latency_ms ? " active" : ""}`;
      btn.textContent = p.label;
      btn.title = p.description;
      btn.addEventListener("click", () => {
        if (!latencySlider) return;
        latencySlider.value = String(p.latency_ms);
        latencySlider.dispatchEvent(new Event("input", { bubbles: true }));
        renderPresets();
        if (latencyConfirm && !latencyConfirm.disabled) {
          latencyConfirm.click();
        }
      });
      presetBar.appendChild(btn);
    }
  }

  function renderQuickBox() {
    quickBox.replaceChildren();
    const title = document.createElement("p");
    title.className = "diy-quick-title";
    const left = document.createElement("span");
    left.textContent = "音源实时热切换（不断连）";
    const right = document.createElement("span");
    right.textContent = modeSummary(config);
    title.append(left, right);

    const pills = document.createElement("div");
    pills.className = "diy-mode-pills";
    const modes: Array<{ id: RoutingMode; label: string }> = [
      { id: "selected_apps", label: "🎵 仅已选软件" },
      { id: "system_all", label: "🖥 整机全部" },
      { id: "exclude_apps", label: "🔇 排除微信等" },
    ];
    for (const m of modes) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `diy-pill${config.mode === m.id ? " active" : ""}`;
      b.textContent = m.label;
      b.addEventListener("click", () => void applyConfig({ ...config, mode: m.id }));
      pills.appendChild(b);
    }
    quickBox.append(title, pills);
  }

  function renderFullCard() {
    fullCard.replaceChildren();
    const header = document.createElement("div");
    header.className = "diy-card-header";
    const h3 = document.createElement("h3");
    h3.textContent = "自由音源路由（支持播放中零断连秒切 & 多软件混音）";
    const badge = document.createElement("span");
    badge.className = "diy-badge";
    badge.textContent = config.ultra_low_local_buffer ? "⚡ 8ms 极速微缓冲已启用" : "标准低延迟缓冲";
    header.append(h3, badge);

    const pills = document.createElement("div");
    pills.className = "diy-mode-pills";
    const modes: Array<{ id: RoutingMode; label: string }> = [
      { id: "selected_apps", label: "🎵 仅输出勾选的软件（如 QQ 音乐 + 浏览器）" },
      { id: "system_all", label: "🖥 输出整台电脑全部声音" },
      { id: "exclude_apps", label: "🔇 整机声音但屏蔽打扰软件（如微信）" },
    ];
    for (const m of modes) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `diy-pill${config.mode === m.id ? " active" : ""}`;
      btn.textContent = m.label;
      btn.addEventListener("click", () => void applyConfig({ ...config, mode: m.id }));
      pills.appendChild(btn);
    }

    fullCard.append(header, pills);

    if (config.mode !== "system_all") {
      const isSelectMode = config.mode === "selected_apps";
      const activeList = isSelectMode ? config.selected_apps : config.excluded_apps;

      const bar = document.createElement("div");
      bar.className = "diy-card-header";
      const hint = document.createElement("span");
      hint.className = "status";
      hint.textContent = isSelectMode
        ? "勾选一个或多个要投送到回音壁的软件（支持同时勾选多款软件实时混音，未打开的软件启动后自动接入）："
        : "勾选不想在回音壁里响起的软件（其余电脑声音全部正常输出）：";
      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "secondary";
      refreshBtn.textContent = "刷新运行中软件";
      refreshBtn.addEventListener("click", () => void refreshRunningApps());
      bar.append(hint, refreshBtn);

      const listEl = document.createElement("div");
      listEl.className = "diy-app-list";
      for (const item of mergedCandidates(activeList)) {
        const row = document.createElement("label");
        row.className = "diy-app-item";
        const left = document.createElement("div");
        left.className = "diy-app-left";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = item.checked;
        cb.addEventListener("change", () => {
          const updated = cb.checked
            ? [...activeList, { exe_name: item.exe_name, display_name: item.display_name, last_path: item.path }]
            : activeList.filter((a) => a.exe_name !== item.exe_name);
          const next = isSelectMode
            ? { ...config, selected_apps: updated }
            : { ...config, excluded_apps: updated };
          void applyConfig(next);
        });
        const nameSpan = document.createElement("span");
        nameSpan.textContent = item.display_name;
        const exeSpan = document.createElement("span");
        exeSpan.className = "diy-app-exe";
        exeSpan.textContent = `(${item.exe_name})`;
        left.append(cb, nameSpan, exeSpan);
        row.appendChild(left);

        if (item.is_playing) {
          const tag = document.createElement("span");
          tag.className = "diy-playing-tag";
          tag.textContent = "🔊 正在发声";
          row.appendChild(tag);
        }
        listEl.appendChild(row);
      }

      const customRow = document.createElement("div");
      customRow.className = "diy-custom-row";
      const customInput = document.createElement("input");
      customInput.placeholder = "手动添加进程名（例如 QQMusic.exe、PotPlayerMini64.exe、chrome.exe）";
      const customAdd = document.createElement("button");
      customAdd.type = "button";
      customAdd.textContent = "添加软件";
      const addCustom = () => {
        const raw = customInput.value.trim();
        if (!raw) return;
        const exe = raw.toLowerCase().endsWith(".exe") ? raw.toLowerCase() : `${raw.toLowerCase()}.exe`;
        const entry: AppTarget = { exe_name: exe, display_name: raw.replace(/\.exe$/i, "") };
        const next = isSelectMode
          ? { ...config, selected_apps: [...config.selected_apps, entry] }
          : { ...config, excluded_apps: [...config.excluded_apps, entry] };
        customInput.value = "";
        void applyConfig(next);
      };
      customAdd.addEventListener("click", addCustom);
      customInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") addCustom();
      });
      customRow.append(customInput, customAdd);

      fullCard.append(bar, listEl, customRow);
    }

    const ultraLabel = document.createElement("label");
    ultraLabel.className = "check-row";
    ultraLabel.style.marginTop = "10px";
    const ultraCb = document.createElement("input");
    ultraCb.type = "checkbox";
    ultraCb.checked = config.ultra_low_local_buffer;
    ultraCb.addEventListener("change", () => {
      void applyConfig({ ...config, ultra_low_local_buffer: ultraCb.checked });
    });
    const ultraText = document.createElement("span");
    ultraText.textContent = "极速内网直连模式（8ms 本地单包预热 / 32ms 零积压队列，几米无遮挡 Wi-Fi 推荐开启）";
    ultraLabel.append(ultraCb, ultraText);
    fullCard.appendChild(ultraLabel);
  }

  function renderAll() {
    renderFullCard();
    renderQuickBox();
    renderPresets();
  }

  latencySlider?.addEventListener("input", renderPresets);
  void listen<{ config: DiyRoutingConfig }>("diy://routing-changed", (ev) => {
    if (ev.payload?.config) {
      config = ev.payload.config;
      renderAll();
    }
  });

  renderAll();
}
