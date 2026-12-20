import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface SoundbarStatus {
  ip: string;
  reachable: boolean;
  model: string;
  power: string;
  volume: number;
  max_volume: number;
  muted: boolean;
  bass: number;
  treble: number;
  balance: number;
  loudness: boolean;
  eq_enabled: boolean;
  postprocessing: boolean;
  display_brightness: number;
  standby_display: boolean;
}

export async function mountSoundbarControlUi(): Promise<void> {
  // 1. Add "🎛 回音壁直控" tab to sidebar navigation & view container
  const nav = document.querySelector("nav.navigation");
  const viewContainer = document.querySelector(".view-container");
  if (!nav || !viewContainer) return;

  const navBtn = document.createElement("button");
  navBtn.type = "button";
  navBtn.className = "nav-item";
  navBtn.dataset.view = "soundbar";
  navBtn.setAttribute("aria-controls", "view-soundbar");
  navBtn.textContent = "🎛 回音壁直控";
  nav.insertBefore(navBtn, nav.children[1] ?? null);

  const viewSection = document.createElement("section");
  viewSection.id = "view-soundbar";
  viewSection.className = "view";
  viewSection.hidden = true;
  viewContainer.appendChild(viewSection);

  // Sync tab switching between original nav buttons and our new tab
  const allNavBtns = Array.from(nav.querySelectorAll<HTMLButtonElement>("button[data-view]"));
  for (const btn of allNavBtns) {
    btn.addEventListener("click", () => {
      const target = btn.dataset.view;
      for (const candidate of allNavBtns) {
        const active = candidate.dataset.view === target;
        if (active) candidate.setAttribute("aria-current", "page");
        else candidate.removeAttribute("aria-current");
        const panel = document.getElementById(`view-${candidate.dataset.view}`);
        if (panel) panel.hidden = !active;
      }
    });
  }

  // 2. Also mount compact always-visible Soundbar Remote inside right-hand playback column
  const playbackPanel = document.querySelector("aside.playback-panel");
  const quickRemote = document.createElement("div");
  quickRemote.className = "diy-card diy-sb-mini";
  playbackPanel?.appendChild(quickRemote);

  let status: SoundbarStatus | null = null;
  let busy = false;
  let sliderDebounce: number | null = null;

  async function refreshStatus(ip?: string) {
    try {
      status = await invoke<SoundbarStatus>("diy_dispatch", {
        action: "soundbar_status",
        payload: ip ? { ip } : null,
      });
      renderAll();
    } catch (err) {
      console.warn("Soundbar status query failed:", err);
    }
  }

  async function sendCmd(cmdPayload: Record<string, unknown>) {
    if (busy) return;
    busy = true;
    try {
      status = await invoke<SoundbarStatus>("diy_dispatch", {
        action: "soundbar_cmd",
        payload: status?.ip ? { ip: status.ip, ...cmdPayload } : cmdPayload,
      });
      renderAll();
    } catch (err) {
      console.error("Soundbar cmd failed:", err);
    } finally {
      busy = false;
    }
  }

  function sendDebounced(cmdPayload: Record<string, unknown>) {
    if (sliderDebounce) window.clearTimeout(sliderDebounce);
    sliderDebounce = window.setTimeout(() => {
      void sendCmd(cmdPayload);
    }, 110);
  }

  async function applySoundPreset(bass: number, treble: number, loudness: boolean, led?: number) {
    await sendCmd({ cmd: "set_bass", bass });
    await sendCmd({ cmd: "set_treble", treble });
    await sendCmd({ cmd: "set_loudness", enabled: loudness });
    if (led !== undefined) {
      await sendCmd({ cmd: "set_display_brightness", brightness: led });
    }
  }

  function renderQuickRemote() {
    quickRemote.replaceChildren();
    if (!status || !status.reachable) {
      const p = document.createElement("p");
      p.className = "status";
      p.textContent = "正在连接局域网 TCL 回音壁直控接口…";
      quickRemote.appendChild(p);
      return;
    }

    const isOnline = status.power === "online";
    const head = document.createElement("div");
    head.className = "diy-card-header";
    const title = document.createElement("h3");
    title.textContent = `🎛 ${status.model} 硬件直控`;
    const badge = document.createElement("span");
    badge.className = `diy-badge ${isOnline ? "diy-badge-on" : "diy-badge-standby"}`;
    badge.textContent = isOnline ? "🟢 已开机" : "🌙 待机中";
    head.append(title, badge);

    // Power & Mute quick row
    const btnRow = document.createElement("div");
    btnRow.className = "diy-mode-pills";
    const pwrBtn = document.createElement("button");
    pwrBtn.type = "button";
    pwrBtn.className = `diy-pill${isOnline ? " active" : ""}`;
    pwrBtn.textContent = isOnline ? "🌙 关机待机" : "⚡ 唤醒开机";
    pwrBtn.addEventListener("click", () => void sendCmd({ cmd: "set_power", online: !isOnline }));

    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = `diy-pill${status.muted ? " active" : ""}`;
    muteBtn.textContent = status.muted ? "🔊 取消静音" : "🔇 硬件静音";
    muteBtn.addEventListener("click", () => void sendCmd({ cmd: "set_mute", muted: !status!.muted }));

    const fullBtn = document.createElement("button");
    fullBtn.type = "button";
    fullBtn.className = "diy-pill";
    fullBtn.textContent = "🎚 调音 / 灯光";
    fullBtn.addEventListener("click", () => navBtn.click());
    btnRow.append(pwrBtn, muteBtn, fullBtn);

    // Hardware volume 0..100 (1:1 with front LED!)
    const volRow = document.createElement("div");
    volRow.className = "diy-sb-slider-row";
    const volTop = document.createElement("div");
    volTop.className = "diy-quick-title";
    const volLbl = document.createElement("span");
    volLbl.textContent = "机身硬件主音量 (LED 同步)";
    const volVal = document.createElement("strong");
    volVal.textContent = status.muted ? `静音 (${status.volume})` : `${status.volume} / 100`;
    volTop.append(volLbl, volVal);

    const volCtrl = document.createElement("div");
    volCtrl.className = "diy-sb-vol-ctrl";
    const minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "diy-step-btn";
    minusBtn.textContent = "-2";
    minusBtn.addEventListener("click", () => void sendCmd({ cmd: "step_volume", delta: -2 }));

    const volInput = document.createElement("input");
    volInput.type = "range";
    volInput.min = "0";
    volInput.max = String(status.max_volume || 100);
    volInput.value = String(status.volume);
    volInput.addEventListener("input", () => {
      volVal.textContent = `${volInput.value} / 100`;
      sendDebounced({ cmd: "set_volume", volume: Number(volInput.value) });
    });

    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "diy-step-btn";
    plusBtn.textContent = "+2";
    plusBtn.addEventListener("click", () => void sendCmd({ cmd: "step_volume", delta: 2 }));

    volCtrl.append(minusBtn, volInput, plusBtn);
    volRow.append(volTop, volCtrl);

    quickRemote.append(head, btnRow, volRow);
  }

  function renderFullPage() {
    viewSection.replaceChildren();
    const heading = document.createElement("div");
    heading.className = "page-heading";
    const hDiv = document.createElement("div");
    const h2 = document.createElement("h2");
    h2.textContent = status?.reachable ? `${status.model} 电脑直控中心 (${status.ip})` : "回音壁局域网直控中心";
    const intro = document.createElement("p");
    intro.textContent = "通过局域网 8080 端口毫秒级直接操控回音壁硬件功放、真实主音量、B&O 高低音 DSP 与机身屏幕灯光。";
    hDiv.append(h2, intro);
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.textContent = "刷新回音壁状态";
    refreshBtn.addEventListener("click", () => void refreshStatus());
    heading.append(hDiv, refreshBtn);
    viewSection.appendChild(heading);

    if (!status || !status.reachable) {
      const card = document.createElement("div");
      card.className = "diy-card";
      card.textContent = "暂未探测到回音壁 8080 控制接口，请确认回音壁已通电连入同一局域网后点击「刷新回音壁状态」。";
      viewSection.appendChild(card);
      return;
    }

    const s = status;
    const isOnline = s.power === "online";

    // Card 1: Power & Master Volume
    const pwrCard = document.createElement("section");
    pwrCard.className = "diy-card";
    pwrCard.innerHTML = `<div class="diy-card-header"><h3>⚡ 电源与机身硬件音量</h3><span class="diy-badge ${isOnline ? "diy-badge-on" : "diy-badge-standby"}">${isOnline ? "🟢 功放已开机 (Online)" : "🌙 网络待机休眠 (Standby)"}</span></div>`;

    const pwrBtns = document.createElement("div");
    pwrBtns.className = "diy-preset-row";
    const bOn = document.createElement("button");
    bOn.type = "button";
    bOn.className = `diy-preset-btn${isOnline ? " active" : ""}`;
    bOn.textContent = "⚡ 唤醒开机";
    bOn.addEventListener("click", () => void sendCmd({ cmd: "set_power", online: true }));

    const bOff = document.createElement("button");
    bOff.type = "button";
    bOff.className = `diy-preset-btn${!isOnline ? " active" : ""}`;
    bOff.textContent = "🌙 进入待机休眠";
    bOff.addEventListener("click", () => void sendCmd({ cmd: "set_power", online: false }));

    const bMute = document.createElement("button");
    bMute.type = "button";
    bMute.className = `diy-preset-btn${s.muted ? " active" : ""}`;
    bMute.textContent = s.muted ? "🔊 已静音（点击恢复出声）" : "🔇 一键硬件静音";
    bMute.addEventListener("click", () => void sendCmd({ cmd: "set_mute", muted: !s.muted }));
    pwrBtns.append(bOn, bOff, bMute);
    pwrCard.appendChild(pwrBtns);

    pwrCard.appendChild(
      makeSliderRow(
        "回音壁机身主音量（与回音壁前面板 LED 数字完全一致）",
        0,
        s.max_volume || 100,
        1,
        s.volume,
        (v) => `${v}`,
        (v) => sendDebounced({ cmd: "set_volume", volume: v }),
        [
          { label: "-5", onClick: () => void sendCmd({ cmd: "step_volume", delta: -5 }) },
          { label: "+5", onClick: () => void sendCmd({ cmd: "step_volume", delta: 5 }) },
        ]
      )
    );
    pwrCard.appendChild(
      makeSliderRow(
        "最大音量保护上限（防止误拉滑块突然炸街）",
        30,
        100,
        5,
        s.max_volume,
        (v) => `上限 ${v}`,
        (v) => sendDebounced({ cmd: "set_max_volume", max_volume: v })
      )
    );

    // Card 2: Hardware DSP Tone & Sound Presets
    const dspCard = document.createElement("section");
    dspCard.className = "diy-card";
    dspCard.innerHTML = `<div class="diy-card-header"><h3>🎚 硬件 DSP 声学与重低音调校</h3><span class="diy-badge">对 AirPlay / 电视 HDMI / 蓝牙全局生效</span></div>`;

    const sceneBar = document.createElement("div");
    sceneBar.className = "diy-preset-row";
    const scenes = [
      { label: "🎵 HIFI 原音均衡", fn: () => void applySoundPreset(0, 0, false) },
      { label: "🔥 澎湃重低音 (音乐/HipHop)", fn: () => void applySoundPreset(5.5, 1.5, true) },
      { label: "🎬 影院对白增强", fn: () => void applySoundPreset(-1.0, 4.0, false) },
      { label: "🌙 深夜防扰邻 + 关机身灯", fn: () => void applySoundPreset(-6.0, 0.5, false, 0) },
    ];
    for (const sc of scenes) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "diy-preset-btn";
      b.textContent = sc.label;
      b.addEventListener("click", sc.fn);
      sceneBar.appendChild(b);
    }
    dspCard.appendChild(sceneBar);

    dspCard.appendChild(
      makeSliderRow(
        "重低音炮增益 (Bass)",
        -10,
        10,
        0.5,
        s.bass,
        (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`,
        (v) => sendDebounced({ cmd: "set_bass", bass: v }),
        [{ label: "归零", onClick: () => void sendCmd({ cmd: "set_bass", bass: 0 }) }]
      )
    );
    dspCard.appendChild(
      makeSliderRow(
        "高音通透度 (Treble)",
        -10,
        10,
        0.5,
        s.treble,
        (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`,
        (v) => sendDebounced({ cmd: "set_treble", treble: v }),
        [{ label: "归零", onClick: () => void sendCmd({ cmd: "set_treble", treble: 0 }) }]
      )
    );
    dspCard.appendChild(
      makeSliderRow(
        "左右声场平衡 (Balance)",
        -10,
        10,
        0.5,
        s.balance,
        (v) => (v === 0 ? "居中 0.0" : v < 0 ? `偏左 ${v.toFixed(1)}` : `偏右 +${v.toFixed(1)}`),
        (v) => sendDebounced({ cmd: "set_balance", balance: v }),
        [{ label: "居中", onClick: () => void sendCmd({ cmd: "set_balance", balance: 0 }) }]
      )
    );

    dspCard.appendChild(
      makeCheckRow("等响度动态补偿 (Loudness · 低音量听歌时自动增强低频下潜)", s.loudness, (checked) =>
        void sendCmd({ cmd: "set_loudness", enabled: checked })
      )
    );
    dspCard.appendChild(
      makeCheckRow("启用硬件均衡器 (Equalizer)", s.eq_enabled, (checked) =>
        void sendCmd({ cmd: "set_eq", enabled: checked })
      )
    );
    dspCard.appendChild(
      makeCheckRow("启用 B&O / Illusonic 环绕声场后处理 (Postprocessing)", s.postprocessing, (checked) =>
        void sendCmd({ cmd: "set_postprocessing", enabled: checked })
      )
    );

    // Card 3: Front LED Display Brightness
    const ledCard = document.createElement("section");
    ledCard.className = "diy-card";
    ledCard.innerHTML = `<div class="diy-card-header"><h3>💡 回音壁机身 LED 显示屏控制</h3></div>`;
    const ledRow = document.createElement("div");
    ledRow.className = "diy-mode-pills";
    ledRow.style.gridTemplateColumns = "repeat(4, minmax(0, 1fr))";
    for (const opt of [
      { val: 0, label: "🌑 关闭屏幕" },
      { val: 25, label: "🌘 暗光 25%" },
      { val: 50, label: "🌗 适中 50%" },
      { val: 100, label: "🌕 明亮 100%" },
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `diy-pill${s.display_brightness === opt.val ? " active" : ""}`;
      b.textContent = opt.label;
      b.addEventListener("click", () => void sendCmd({ cmd: "set_display_brightness", brightness: opt.val }));
      ledRow.appendChild(b);
    }
    ledCard.appendChild(ledRow);
    ledCard.appendChild(
      makeCheckRow("待机时在机身屏幕保留时间显示", s.standby_display, (checked) =>
        void sendCmd({ cmd: "set_standby_display", enabled: checked })
      )
    );

    viewSection.append(pwrCard, dspCard, ledCard);
  }

  function renderAll() {
    renderQuickRemote();
    renderFullPage();
  }

  void listen<SoundbarStatus>("diy://soundbar-updated", (ev) => {
    if (ev.payload) {
      status = ev.payload;
      renderAll();
    }
  });

  await refreshStatus();
  window.setInterval(() => {
    if (!busy && !document.hidden) void refreshStatus();
  }, 5000);
}

function makeSliderRow(
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  fmt: (v: number) => string,
  onInput: (v: number) => void,
  actions?: Array<{ label: string; onClick: () => void }>
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "diy-sb-slider-row";
  const top = document.createElement("div");
  top.className = "diy-quick-title";
  const span = document.createElement("span");
  span.textContent = label;
  const valOut = document.createElement("strong");
  valOut.textContent = fmt(value);
  top.append(span, valOut);

  const ctrl = document.createElement("div");
  ctrl.className = "diy-sb-vol-ctrl";
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.addEventListener("input", () => {
    const n = Number(input.value);
    valOut.textContent = fmt(n);
    onInput(n);
  });
  ctrl.appendChild(input);

  if (actions) {
    for (const act of actions) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "diy-step-btn";
      b.textContent = act.label;
      b.addEventListener("click", act.onClick);
      ctrl.appendChild(b);
    }
  }
  wrap.append(top, ctrl);
  return wrap;
}

function makeCheckRow(label: string, checked: boolean, onChange: (c: boolean) => void): HTMLElement {
  const row = document.createElement("label");
  row.className = "check-row";
  row.style.marginTop = "8px";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = checked;
  cb.addEventListener("change", () => onChange(cb.checked));
  const txt = document.createElement("span");
  txt.textContent = label;
  row.append(cb, txt);
  return row;
}
