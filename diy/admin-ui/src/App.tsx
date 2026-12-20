import { useCallback, useMemo, useState } from "react";
import { Activity, AudioLines, Radio, SlidersHorizontal, Speaker } from "lucide-react";
import {
  AdminShell,
  AppearanceButton,
  CommandPalette,
  navCommands,
  useNotify,
  type NavItem,
  type WorkspaceItem,
} from "@ankotti/admin-ui";
import { AudioRoutingPage } from "./AudioRoutingPage";
import { DiagnosticsPage } from "./DiagnosticsPage";
import { SoundbarPage } from "./SoundbarPage";
import { SpeakersPage } from "./SpeakersPage";
import { WindowControls } from "./WindowControls";
import { backend } from "./ipc";
import { primaryIpOf, routesFor } from "./types";
import { useAirSendState } from "./useAirSendState";

export function App() {
  const notify = useNotify();
  const s = useAirSendState();
  const [activeTab, setActiveTab] = useState("speakers");
  const [openTabs, setOpenTabs] = useState<string[]>(["speakers"]);

  const navigate = useCallback((id: string) => {
    setOpenTabs((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setActiveTab(id);
  }, []);

  const closeTab = useCallback((id: string) => {
    if (id === "speakers") return;
    setOpenTabs((prev) => {
      const next = prev.filter((x) => x !== id);
      setActiveTab((cur) => (cur === id ? (next[next.length - 1] ?? "speakers") : cur));
      return next;
    });
  }, []);

  const closeTabs = useCallback((ids: readonly string[]) => {
    const drop = new Set(ids.filter((id) => id !== "speakers"));
    setOpenTabs((prev) => {
      const next = prev.filter((x) => !drop.has(x));
      setActiveTab((cur) => (drop.has(cur) ? (next[next.length - 1] ?? "speakers") : cur));
      return next;
    });
  }, []);

  const navigation: NavItem[] = useMemo(
    () => [
      {
        id: "speakers",
        title: "无线音箱与推流",
        icon: Speaker,
        badge: s.activeStreams.length > 0 ? "推流中" : s.devices.length || undefined,
        keywords: "音箱 回音壁 AirPlay 推流 连接 扫描 Q95K",
      },
      {
        id: "soundbar",
        title: "回音壁硬件直控",
        icon: SlidersHorizontal,
        group: "硬件与声学",
        badge: s.soundbar?.reachable ? `${s.soundbar.volume}` : undefined,
        keywords: "TCL Q95K 音量 低音炮 Bass Treble EQ 待机 唤醒 屏幕亮度 遥控",
      },
      {
        id: "routing",
        title: "音源路由与低延迟",
        icon: AudioLines,
        group: "硬件与声学",
        badge: `${s.latencyMs}ms`,
        keywords: "QQ音乐 微信 应用分流 混音 延迟 50ms 80ms gPTP 静音 声卡 WASAPI",
      },
      {
        id: "diagnostics",
        title: "运行诊断与日志",
        icon: Activity,
        group: "系统监控",
        keywords: "诊断 日志 抖动 RTP ALAC 导出 JSON",
      },
    ],
    [s.activeStreams.length, s.devices.length, s.soundbar, s.latencyMs],
  );

  const pageMap: Record<string, WorkspaceItem> = {
    speakers: {
      id: "speakers",
      title: "无线音箱与推流",
      icon: Speaker,
      pinned: true,
      closable: false,
      content: (
        <SpeakersPage
          devices={s.devices}
          activeStreams={s.activeStreams}
          busyDeviceId={s.busyDeviceId}
          actionBusy={s.actionBusy}
          volumePct={s.volumePct}
          latencyMs={s.latencyMs}
          legacyTiming={s.audioOptions.legacy_timing}
          multiDevice={s.multiDevice}
          autoReconnect={s.autoReconnect}
          routingMode={s.routing.mode}
          soundbar={s.soundbar}
          liveState={s.live.state}
          liveTime={s.live.dataTime}
          streamError={s.streamError}
          onClearError={() => s.setStreamError(null)}
          onRescan={async () => {
            await s.startDiscoveryScan();
          }}
          onConnect={s.handleConnect}
          onDisconnect={s.handleDisconnect}
          onStopAll={s.handleStopAll}
          onVolumePreview={s.setVolumePct}
          onVolumeCommit={s.handleVolumeCommit}
          onMultiDeviceChange={async (enabled) => {
            await backend.saveMultiDevice(enabled);
            s.setMultiDevice(enabled);
          }}
          onAutoReconnectChange={async (enabled) => {
            s.setAutoReconnect(enabled);
            const firstDev = s.devices.find((d) =>
              s.activeStreams.some((st) => st.ip === primaryIpOf(d)),
            );
            if (firstDev) {
              await backend.patchReceiverPreferences(firstDev.id, { reconnect: enabled });
            }
          }}
          onQuickRoutingChange={s.handleQuickRouting}
          onAddManualDevice={async (ip, port, name) => {
            const dev = await backend.addManualDevice(ip, port, name);
            s.discoveredRef.current.set(dev.id, dev);
            s.syncKnownDevices();
            s.setTargetSoundbarIp(ip);
            s.appendLog(`已按 IP 手动添加设备 ${dev.name}`, `${ip}:${dev.port}`);
            notify(`已添加 ${dev.name}`);
          }}
          onStartGroup={async (firstId, secondId) => {
            const d1 = s.devices.find((d) => d.id === firstId);
            const d2 = s.devices.find((d) => d.id === secondId);
            if (!d1 || !d2) return;
            const r1 = routesFor(s.discoveredRef.current, d1)[0] ?? d1;
            const r2 = routesFor(s.discoveredRef.current, d2)[0] ?? d2;
            await backend.startGroupStreaming({
              deviceIds: [r1.id, r2.id],
              stereoPair: false,
              latencyMs: s.latencyMs,
            });
            s.live.refresh();
            s.appendLog("已启动双音箱 PTP 同步组群推流", `${d1.name} + ${d2.name}`);
            notify("双音箱同步推流已启动");
          }}
          onNavigate={navigate}
        />
      ),
    },
    soundbar: {
      id: "soundbar",
      title: "回音壁硬件直控",
      icon: SlidersHorizontal,
      content: (
        <SoundbarPage
          status={s.soundbar}
          liveState={s.live.state}
          liveTime={s.live.dataTime}
          onRefresh={async (ip) => {
            if (ip) s.setTargetSoundbarIp(ip);
            const sb = await backend.getSoundbarStatus(ip ?? s.targetSoundbarIp);
            s.setSoundbar(sb);
          }}
          onCommand={s.handleSoundbarCmd}
        />
      ),
    },
    routing: {
      id: "routing",
      title: "音源路由与低延迟",
      icon: AudioLines,
      content: (
        <AudioRoutingPage
          routing={s.routing}
          runningApps={s.runningApps}
          presets={s.presets}
          audioEndpoints={s.audioEndpoints}
          audioOptions={s.audioOptions}
          latencyMs={s.latencyMs}
          localBuffer={s.localBuffer}
          actionBusy={s.actionBusy}
          onSaveRouting={s.handleSaveRouting}
          onRefreshApps={async () => {
            s.setRunningApps(await backend.listRunningApps());
          }}
          onSaveAudioOptions={s.handleSaveAudioOptions}
          onRefreshEndpoints={async () => {
            s.setAudioEndpoints(await backend.listAudioOutputs());
          }}
          onApplyLatency={s.handleApplyLatency}
          onSaveLocalBuffer={async (enabled) => {
            await backend.saveLocalBuffer(enabled);
            s.setLocalBuffer(enabled);
            s.setRouting((r) => ({ ...r, ultra_low_local_buffer: enabled }));
            notify(`24ms 本地超低延迟微缓冲已${enabled ? "开启" : "关闭"}`);
          }}
        />
      ),
    },
    diagnostics: {
      id: "diagnostics",
      title: "运行诊断与日志",
      icon: Activity,
      content: (
        <DiagnosticsPage
          activeStreams={s.activeStreams}
          sessionStatus={s.sessionStatus}
          soundbar={s.soundbar}
          audioOptions={s.audioOptions}
          latencyMs={s.latencyMs}
          runningAppCount={s.runningApps.length}
          diagnosticsJson={s.diagnosticsJson}
          logs={s.logs}
          liveState={s.live.state}
          liveTime={s.live.dataTime}
          onRefreshDiagnostics={async () => {
            const json = await backend.exportDiagnostics();
            s.setDiagnosticsJson(json);
            s.live.refresh();
          }}
        />
      ),
    },
  };

  const tabs = openTabs
    .map((id) => pageMap[id])
    .filter((item): item is WorkspaceItem => Boolean(item));

  const quickCommands = useMemo(
    () =>
      navCommands(navigation, navigate, [
        {
          id: "cmd-mode-all",
          label: "切换音源：捕获整机全部声音",
          group: "快捷操作",
          keywords: "整机 全部 声音 system_all",
          run: () => void s.handleQuickRouting("system_all"),
        },
        {
          id: "cmd-mode-qq",
          label: "切换音源：仅推送 QQ 音乐与已选软件",
          group: "快捷操作",
          keywords: "QQ音乐 已选 混音 selected_apps",
          run: () => void s.handleQuickRouting("selected_apps"),
        },
        {
          id: "cmd-sb-mute",
          label: "回音壁：切换功放静音 / 取消静音",
          group: "快捷操作",
          keywords: "静音 mute Q95K",
          run: () => {
            if (s.soundbar?.reachable) {
              void s.handleSoundbarCmd({ cmd: "set_mute", muted: !s.soundbar.muted });
            }
          },
        },
        {
          id: "cmd-sb-wake",
          label: "回音壁：立即唤醒 TCL Q95K 功放开机",
          group: "快捷操作",
          keywords: "开机 唤醒 电源 standby",
          run: () => void s.handleSoundbarCmd({ cmd: "set_power", online: true }),
        },
      ]),
    [navigation, navigate, s.soundbar],
  );

  return (
    <AdminShell
      logo={<Radio />}
      brand={
        <>
          AirSend <small>DIY 无线音频台</small>
        </>
      }
      crumbRoot="AirSend-DIY"
      navigation={navigation}
      tabs={tabs}
      activeId={activeTab}
      onNavigate={navigate}
      onCloseTab={closeTab}
      onCloseTabs={closeTabs}
      globalShortcut
      account={{
        name: s.soundbar?.reachable ? s.soundbar.model : "本机音频引擎",
        role:
          s.activeStreams.length > 0
            ? `gPTP 无损推流 · ${s.latencyMs} ms`
            : "WASAPI 就绪 · 待推流",
        detail: s.soundbar?.reachable
          ? `${s.soundbar.ip}:8080 · 物理音量 ${s.soundbar.volume}`
          : "局域网 AirPlay 2 控制台",
      }}
      documentTitle={(title) => `${title} · AirSend-DIY`}
      headerActions={
        <>
          <CommandPalette commands={quickCommands} globalShortcut />
          <AppearanceButton />
          <WindowControls />
        </>
      }
    />
  );
}
