import { useCallback, useMemo, useState } from "react";
import { Activity, AudioLines, Cloud, SlidersHorizontal, Speaker } from "lucide-react";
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
import { CloudProfilesPage } from "./CloudProfilesPage";
import { DiagnosticsPage } from "./DiagnosticsPage";
import { SoundbarPage } from "./SoundbarPage";
import { SpeakersPage } from "./SpeakersPage";
import { WindowControls } from "./WindowControls";
import { backend } from "./ipc";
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

  const activePresetLabel = useMemo(
    () =>
      s.tuningPresets.find((p) => p.id === s.routing.software_eq.preset)?.label ?? "自定义调音",
    [s.tuningPresets, s.routing.software_eq.preset],
  );

  const navigation: NavItem[] = useMemo(
    () => [
      {
        id: "speakers",
        title: "无线音箱与推流",
        icon: Speaker,
        badge: s.activeStreams.length > 0 ? "推流中" : s.devices.length || undefined,
        keywords: "音箱 回音壁 AirPlay 推流 连接 同时播放 自动校准 电脑音量 Q95K",
      },
      {
        id: "soundbar",
        title: "回音壁遥控与调音台",
        icon: SlidersHorizontal,
        group: "音量与声学调音",
        badge: `${s.volumePct}%`,
        keywords: "TCL Q95K 音量 调音 均衡器 EQ 重低音 人声 影院 自动校准 同步",
      },
      {
        id: "routing",
        title: "音源路由与低延迟",
        icon: AudioLines,
        group: "音量与声学调音",
        badge: `${s.latencyMs}ms`,
        keywords: "QQ音乐 单独播放某个软件 微信 应用分流 混音 延迟 同时播放 声卡 WASAPI",
      },
      {
        id: "cloud",
        title: "云端与本地配置存档",
        icon: Cloud,
        group: "系统监控",
        keywords: "堡垒机 登录 云端 存储 备份 恢复 存档 配置 预设 JSON QCC3095",
      },
      {
        id: "diagnostics",
        title: "运行诊断与日志",
        icon: Activity,
        group: "系统监控",
        keywords: "诊断 日志 抖动 RTP ALAC 导出 JSON",
      },
    ],
    [s.activeStreams.length, s.devices.length, s.volumePct, s.latencyMs],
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
          allowFullVolume={s.routing.allow_full_volume}
          pcAudio={s.pcAudio}
          localOutput={s.routing.local_output}
          latencyMs={s.latencyMs}
          multiDevice={s.multiDevice}
          autoReconnect={s.autoReconnect}
          routing={s.routing}
          tuningPresets={s.tuningPresets}
          qualityPresets={s.qualityPresets}
          soundbar={s.soundbar}
          calibrating={s.calibrating}
          metronomeActive={s.metronomeActive}
          lastCalibration={s.lastCalibration}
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
          onVolumeDrag={s.handleSoundbarVolumeDrag}
          onVolumeCommit={s.handleSoundbarVolumeCommit}
          onSoundbarMuteChange={async (muted) => {
            await s.handleSoundbarCmd({ cmd: "set_mute", muted });
          }}
          onPcVolumeDrag={s.handlePcVolumeDrag}
          onPcVolumeCommit={s.handlePcVolumeCommit}
          onPcMuteChange={s.handlePcMuteChange}
          onLocalOutputChange={s.handleLocalOutputChange}
          onSyncDelayDrag={s.handleSyncDelayDrag}
          onSyncDelayCommit={s.handleSyncDelayCommit}
          onAutoCalibrate={() => s.handleAutoCalibrate()}
          onToggleMetronome={s.handleToggleMetronome}
          onApplyTuningPreset={s.handleApplyTuningPreset}
          onSelectQuality={s.handleSetStreamQuality}
          onQuickRoutingChange={s.handleQuickRouting}
          onAddManualDevice={async (ip, port, name) => {
            const dev = await backend.addManualDevice(ip, port, name);
            s.discoveredRef.current.set(dev.id, dev);
            s.syncKnownDevices();
            s.setTargetSoundbarIp(ip);
            s.appendLog(`已按 IP 手动添加设备 ${dev.name} (${ip})`);
            notify(`已添加 ${dev.name}`);
          }}
          onStartGroup={async (firstId, secondId) => {
            const streams = await backend.startGroupStreaming({
              deviceIds: [firstId, secondId],
              stereoPair: false,
              latencyMs: s.latencyMs,
            });
            s.setActiveStreams(streams);
            s.appendLog("已启动双音箱同步推流组群");
            notify("双音箱同步组群已启动");
          }}
          onNavigate={navigate}
        />
      ),
    },
    soundbar: {
      id: "soundbar",
      title: "回音壁遥控与调音台",
      icon: SlidersHorizontal,
      content: (
        <SoundbarPage
          status={s.soundbar}
          streaming={s.activeStreams.length > 0}
          activeStreams={s.activeStreams}
          receiverVolumes={s.receiverVolumes}
          volumePct={s.volumePct}
          allowFullVolume={s.routing.allow_full_volume}
          pcAudio={s.pcAudio}
          localOutput={s.routing.local_output}
          routing={s.routing}
          microphones={s.microphones}
          calibrating={s.calibrating}
          metronomeActive={s.metronomeActive}
          lastCalibration={s.lastCalibration}
          softwareEq={s.routing.software_eq}
          tuningPresets={s.tuningPresets}
          liveState={s.live.state}
          liveTime={s.live.dataTime}
          onRefresh={async (ip) => {
            await s.refreshSoundbar(ip);
            const pc = await backend.getPcAudio().catch(() => null);
            if (pc) s.setPcAudio(pc);
          }}
          onVolumeDrag={s.handleSoundbarVolumeDrag}
          onVolumeCommit={s.handleSoundbarVolumeCommit}
          onToggleAllowFullVolume={async (allow) => {
            await s.handleSaveRouting({ ...s.routing, allow_full_volume: allow });
            notify(allow ? "已解锁 100% 满量程音量调节" : "已开启 60% 安全防炸音上限保护");
          }}
          onPcVolumeDrag={s.handlePcVolumeDrag}
          onPcVolumeCommit={s.handlePcVolumeCommit}
          onPcMuteChange={s.handlePcMuteChange}
          onLocalOutputChange={s.handleLocalOutputChange}
          onSyncDelayDrag={s.handleSyncDelayDrag}
          onSyncDelayCommit={s.handleSyncDelayCommit}
          onAutoCalibrate={s.handleAutoCalibrate}
          onToggleMetronome={s.handleToggleMetronome}
          onSaveAutoSyncTrack={async (auto_sync_track) => {
            const saved = await backend.setSyncDelay({ auto_sync_track });
            s.setRouting(saved);
          }}
          onSaveCalibrationMic={async (calibration_mic_id) => {
            const saved = await backend.setSyncDelay({ calibration_mic_id });
            s.setRouting(saved);
          }}
          onSaveSoftwareEq={s.handleSaveSoftwareEq}
          onSaveSpeakerChannels={s.handleSaveSpeakerChannels}
          onTestSpeakerUnit={s.handleTestSpeakerUnit}
          onSingleReceiverVolume={s.handleSingleReceiverVolume}
          onDisconnectReceiver={s.handleDisconnectReceiver}
          onApplyTuningPreset={s.handleApplyTuningPreset}
          onRoutingUpdated={s.setRouting}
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
          qualityPresets={s.qualityPresets}
          audioEndpoints={s.audioEndpoints}
          audioOptions={s.audioOptions}
          latencyMs={s.latencyMs}
          localBuffer={s.localBuffer}
          actionBusy={s.actionBusy}
          onSaveRouting={s.handleSaveRouting}
          onLocalOutputChange={s.handleLocalOutputChange}
          onSoloSingleApp={async (app) => {
            await s.handleSaveRouting({
              ...s.routing,
              mode: "selected_apps",
              selected_apps: [{ exe_name: app.exe_name, display_name: app.display_name }],
            });
            notify(`已切换为单独只播放「${app.display_name}」`);
          }}
          onRefreshApps={async () => {
            s.setRunningApps(await backend.listRunningApps());
          }}
          onSaveAudioOptions={s.handleSaveAudioOptions}
          onRefreshEndpoints={async () => {
            s.setAudioEndpoints(await backend.listAudioOutputs());
          }}
          onApplyLatency={s.handleApplyLatency}
          onSelectQuality={s.handleSetStreamQuality}
          onSaveLocalBuffer={async (enabled) => {
            await backend.saveLocalBuffer(enabled);
            s.setLocalBuffer(enabled);
            await s.handleSaveRouting({ ...s.routing, ultra_low_local_buffer: enabled });
            notify(`24ms 本地超低延迟微缓冲已${enabled ? "开启" : "关闭"}`);
          }}
        />
      ),
    },
    cloud: {
      id: "cloud",
      title: "云端与本地配置存档",
      icon: Cloud,
      content: (
        <CloudProfilesPage
          onProfileApplied={async () => {
            const st = await backend.getDiyState();
            s.setRouting(st.config);
            await s.refreshSoundbar();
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
          localOutput={s.routing.local_output}
          eqPresetLabel={activePresetLabel}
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
          id: "cmd-auto-cal",
          label: "自动校准：一键麦克风声学校准电脑与回音壁同步延迟",
          group: "双端同步与校准",
          keywords: "自动校准 同步 延迟 麦克风 calibrate sync",
          run: () => void s.handleAutoCalibrate(),
        },
        {
          id: "cmd-out-sync",
          label: "出声切换：电脑 + 回音壁 精准同步播放",
          group: "双端同步与校准",
          keywords: "同时播放 双端 同步 电脑 回音壁 sync",
          run: () => void s.handleLocalOutputChange("sync"),
        },
        {
          id: "cmd-out-sb",
          label: "出声切换：只让回音壁响（电脑静音）",
          group: "双端同步与校准",
          keywords: "只让回音壁响 电脑静音 soundbar_only",
          run: () => void s.handleLocalOutputChange("soundbar_only"),
        },
        ...s.tuningPresets.map((p) => ({
          id: `cmd-tune-${p.id}`,
          label: `调音模式：${p.label}（${p.description}）`,
          group: "一键调音模式",
          keywords: `调音 EQ ${p.label} ${p.id}`,
          run: () => void s.handleApplyTuningPreset(p.id),
        })),
      ]),
    [navigation, navigate, s.tuningPresets],
  );

  return (
    <div className="airsend-desktop-shell">
      <AdminShell
        logo={<img src="/favicon.png" alt="" className="airsend-brand-icon" />}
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
            ? `${s.routing.local_output === "sync" ? `双端同步 (+${s.routing.sync_delay_ms}ms)` : "回音壁独播"} · ${activePresetLabel}`
            : "仅电脑本机出声 · 待推流",
        detail: `回音壁 ${s.volumePct}% · 电脑 ${s.pcAudio.volume_pct}%${s.pcAudio.muted ? " (静音)" : ""}`,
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
    </div>
  );
}
