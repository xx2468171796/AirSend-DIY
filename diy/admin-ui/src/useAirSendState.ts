import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useLiveResource, useNotify } from "@ankotti/admin-ui";
import {
  DEFAULT_ROUTING, airplayScalarForHwVol, commitSoundbarVolume, fetchReceiverVolumesIpc,
  pinRememberedSoundbar, pushLiveSoundbarVolume, saveSpeakerChannelsIpc, setSingleReceiverVolumeIpc,
  setStreamQualityIpc, sortDevicesPreferSoundbar, triggerSpeakerUnitTestIpc, tryReconnectRememberedDevice,
} from "./airSendHelpers";
import { backend } from "./ipc";
import { PREVIEW_PRESETS, PREVIEW_QUALITY_PRESETS, PREVIEW_TUNING_PRESETS } from "./previewMock";
import {
  groupDevices, primaryIpOf, routesFor,
  type ActivityEntry, type AudioEndpoint, type AudioOptions, type CalibrationReport,
  type Device, type DiyRoutingConfig, type LatencyPreset, type LocalOutput,
  type MicEndpointInfo, type PcAudioState, type ReceiverVolumeItem, type RoutingMode,
  type RunningAudioApp, type SessionStatus, type SoftwareEqConfig,
  type SoundbarCommandPayload, type SoundbarStatus, type SpeakerChannelsConfig,
  type StreamQualityMode, type StreamQualityPresetInfo, type StreamingInfo, type TuningPresetInfo,
} from "./types";

export function useAirSendState() {
  const notify = useNotify();
  const discoveredRef = useRef<Map<string, Device>>(new Map());
  const sbDragAtRef = useRef(0);
  const pcDragAtRef = useRef(0);
  const syncDragAtRef = useRef(0);
  const cancelAutoConnectRef = useRef(false);
  const rememberedIpRef = useRef<string | undefined>(undefined);

  const [devices, setDevices] = useState<Device[]>([]);
  const [activeStreams, setActiveStreams] = useState<StreamingInfo[]>([]);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [volumePct, setVolumePct] = useState(20);
  const [pcAudio, setPcAudio] = useState<PcAudioState>({ volume_pct: 40, muted: false, endpoint_id: "" });
  const [latencyMs, setLatencyMs] = useState(320);
  const [multiDevice, setMultiDevice] = useState(true);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [localBuffer, setLocalBuffer] = useState(true);
  const [audioEndpoints, setAudioEndpoints] = useState<AudioEndpoint[]>([]);
  const [audioOptions, setAudioOptions] = useState<AudioOptions>({
    device_id: null, mute_local: false, legacy_timing: false,
  });
  const [routing, setRouting] = useState<DiyRoutingConfig>(DEFAULT_ROUTING);
  const [runningApps, setRunningApps] = useState<RunningAudioApp[]>([]);
  const [presets, setPresets] = useState<LatencyPreset[]>(PREVIEW_PRESETS);
  const [tuningPresets, setTuningPresets] = useState<TuningPresetInfo[]>(PREVIEW_TUNING_PRESETS);
  const [qualityPresets, setQualityPresets] = useState<StreamQualityPresetInfo[]>(PREVIEW_QUALITY_PRESETS);
  const [receiverVolumes, setReceiverVolumes] = useState<ReceiverVolumeItem[]>([]);
  const [microphones, setMicrophones] = useState<MicEndpointInfo[]>([]);
  const [metronomeActive, setMetronomeActive] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [lastCalibration, setLastCalibration] = useState<CalibrationReport | null>(null);
  const [soundbar, setSoundbar] = useState<SoundbarStatus | undefined>(undefined);
  const [targetSoundbarIp, setTargetSoundbarIp] = useState<string | undefined>(undefined);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus | undefined>(undefined);
  const [diagnosticsJson, setDiagnosticsJson] = useState("");
  const [logs, setLogs] = useState<ActivityEntry[]>([]);

  const appendLog = useCallback(
    (summary: string, target = "AirSend-DIY", result: ActivityEntry["result"] = "ok", detail?: string) => {
      setLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          at: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
          actor: "控制台", summary, target, result, detail,
        },
        ...prev.slice(0, 99),
      ]);
    },
    [],
  );

  const syncKnownDevices = useCallback(() => {
    setDevices(sortDevicesPreferSoundbar(groupDevices(discoveredRef.current).values(), rememberedIpRef.current));
  }, []);

  const live = useLiveResource<{
    streams: StreamingInfo[];
    session: SessionStatus;
    sb: SoundbarStatus | null;
  }>(
    "airsend-live-streams",
    async () => {
      const [streams, session, sb] = await Promise.all([
        backend.listStreaming(),
        backend.getSessionStatus().catch(() => ({ generation: 0, mute_status: "off", group_mode: false })),
        backend.getSoundbarStatus(targetSoundbarIp).catch(() => null),
      ]);
      return { streams, session, sb };
    },
    { intervalMs: 3000 },
  );

  useEffect(() => {
    if (!live.data) return;
    setActiveStreams(live.data.streams);
    setSessionStatus(live.data.session);
    if (live.data.sb?.reachable) {
      setSoundbar(live.data.sb);
      // Bidirectional sync: mirror real hardware volume when changed via phone app or remote
      if (live.data.streams.length > 0 && live.data.sb.power === "online" && live.data.sb.volume > 1 && Date.now() - sbDragAtRef.current > 2400) {
        setVolumePct(Math.min(routing.allow_full_volume ? 100 : 60, live.data.sb.volume));
      }
    }
    if (live.data.streams.length > 0) {
      void fetchReceiverVolumesIpc().then(setReceiverVolumes).catch(() => {});
    } else {
      setReceiverVolumes([]);
    }
  }, [live.data, routing.allow_full_volume]);

  const startDiscoveryScan = useCallback(async () => {
    discoveredRef.current.clear();
    void backend.getLastDevice().then((last) => {
      if (last?.ip) {
        rememberedIpRef.current = last.ip;
        syncKnownDevices();
      }
    }).catch(() => {});
    // Only fallback-pin via manual RTSP probe if mDNS hasn't advertised the soundbar after 3.8s (e.g. standby)
    setTimeout(() => void pinRememberedSoundbar(discoveredRef.current, syncKnownDevices), 3800);
    syncKnownDevices();
    return backend.startDiscovery(
      (dev) => { discoveredRef.current.set(dev.id, dev); syncKnownDevices(); },
      (removedId) => {
        discoveredRef.current.delete(removedId);
        syncKnownDevices();
        setTimeout(() => void pinRememberedSoundbar(discoveredRef.current, syncKnownDevices), 1200);
      },
    );
  }, [syncKnownDevices]);

  const refreshSoundbar = useCallback(
    async (ip?: string) => {
      if (ip) setTargetSoundbarIp(ip);
      const sb = await backend.getSoundbarStatus(ip ?? targetSoundbarIp);
      setSoundbar(sb);
      return sb;
    },
    [targetSoundbarIp],
  );

  useEffect(() => {
    const onFocus = () => {
      void backend.getPcAudio().then(setPcAudio).catch(() => {});
      if (!targetSoundbarIp) return;
      void backend.getSoundbarStatus(targetSoundbarIp).then((sb) => {
        if (!sb.reachable) return;
        setSoundbar(sb);
        if (activeStreams.length > 0 && sb.power === "online" && sb.volume > 1 && Date.now() - sbDragAtRef.current > 2400) {
          setVolumePct(Math.min(routing.allow_full_volume ? 100 : 60, sb.volume));
        }
      }).catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [targetSoundbarIp, routing.allow_full_volume, activeStreams.length]);

  useEffect(() => {
    let cleanupDiscovery: (() => void) | undefined;
    let cleanupEvents: (() => void) | undefined;
    let cancelled = false;

    const init = async () => {
      cleanupDiscovery = await startDiscoveryScan();
      cleanupEvents = await backend.subscribeEvents({
        onAirPlayError: (p) => {
          const msg = `无线推流链路中断 (${p.code})`;
          setStreamError(msg);
          appendLog(msg, "AirPlay 2", "failed");
          live.refresh();
        },
        onSession: (p) => { if (p.code === "streaming") setStreamError(null); live.refresh(); },
        onRoutingChanged: () => {
          void backend.getDiyState().then((st) => {
            setRouting(st.config);
            setRunningApps(st.running_apps);
            if (st.pc_audio) setPcAudio(st.pc_audio);
            if (st.microphones) setMicrophones(st.microphones);
          });
        },
        onSoundbarUpdated: setSoundbar,
      });

      const [lat, multi, buf, endpoints, opts, diy, streams, sb] = await Promise.all([
        backend.getLatency(),
        backend.getMultiDevice().catch(() => true),
        backend.getLocalBuffer().catch(() => true),
        backend.listAudioOutputs(),
        backend.getAudioOptions(),
        backend.getDiyState(),
        backend.listStreaming(),
        backend.getSoundbarStatus().catch(() => undefined),
      ]);
      if (cancelled) return;

      setLatencyMs(lat); setMultiDevice(multi); setLocalBuffer(buf);
      setAudioEndpoints(endpoints); setAudioOptions(opts);
      setRouting(diy.config); setRunningApps(diy.running_apps);
      if (diy.latency_presets.length > 0) setPresets(diy.latency_presets);
      if (diy.tuning_presets?.length) setTuningPresets(diy.tuning_presets);
      if (diy.quality_presets?.length) setQualityPresets(diy.quality_presets);
      if (diy.pc_audio) setPcAudio(diy.pc_audio);
      if (diy.microphones) setMicrophones(diy.microphones);
      if (typeof diy.metronome_active === "boolean") setMetronomeActive(diy.metronome_active);
      setActiveStreams(streams);
      if (sb) { setSoundbar(sb); setTargetSoundbarIp(sb.ip); }
      const cap = diy.config.allow_full_volume ? 100 : 60;
      const remembered = Math.max(0, Math.min(cap, diy.config.saved_hw_volume ?? 20));
      setVolumePct(remembered);
      appendLog("音频控制台初始化完成", sb?.model ?? "本机 WASAPI");

      if (streams.length === 0 && !cancelAutoConnectRef.current) {
        try {
          const res = await tryReconnectRememberedDevice({
            discovered: discoveredRef.current, syncKnownDevices, defaultLat: lat,
            rememberedVol: remembered, allowFull: diy.config.allow_full_volume,
            isCancelled: () => cancelled || cancelAutoConnectRef.current,
            onTargetIp: setTargetSoundbarIp, onBusy: setBusyDeviceId,
          });
          if (res) {
            setLatencyMs(res.latencyMs);
            setActiveStreams([res.started]);
            appendLog(`已自动恢复连接并应用记忆音量 ${remembered}%`, res.name);
            void refreshSoundbar(res.ip).catch(() => {});
          }
        } catch (err) {
          setStreamError(errorText(err, "自动重连回音壁失败"));
        }
      }
    };

    void init();
    return () => { cancelled = true; cleanupDiscovery?.(); cleanupEvents?.(); };
  }, []);

  const handleConnect = async (device: Device) => {
    cancelAutoConnectRef.current = true;
    setActionBusy(true); setBusyDeviceId(device.id); setStreamError(null);
    try {
      const ip = primaryIpOf(device);
      await refreshSoundbar(ip).catch(() => undefined);
      const prefs = await backend.getReceiverPreferences(device.id).catch(() => null);
      const useLat = prefs?.latency_ms ?? latencyMs;
      const cap = routing.allow_full_volume ? 100 : 60;
      const memVol = Math.max(0, Math.min(cap, routing.saved_hw_volume ?? volumePct));
      const useVol = airplayScalarForHwVol(memVol, routing.allow_full_volume);
      const route = routesFor(discoveredRef.current, device)[0] ?? device;
      await backend.startStreaming({
        deviceId: route.id, ip, port: route.port, name: device.name,
        volume: useVol, latencyMs: useLat, append: multiDevice && activeStreams.length > 0,
      });
      await backend.patchReceiverPreferences(device.id, { volume: useVol }).catch(() => {});
      await backend.saveLastDevice({ ip, port: route.port, name: device.name });
      rememberedIpRef.current = ip;
      syncKnownDevices();
      setTimeout(() => void refreshSoundbar(ip).catch(() => {}), 1500);
      setLatencyMs(useLat);
      setActiveStreams(await backend.listStreaming());
      const updatedPc = await backend.getPcAudio().catch(() => null);
      if (updatedPc) setPcAudio(updatedPc);
      appendLog(`已开始无损推流（音量 ${memVol}% · ${useLat} ms）`, device.name);
      notify(`已连接 ${device.name}`);
      live.refresh();
    } catch (err) {
      const msg = errorText(err, "连接回音壁失败");
      setStreamError(msg); appendLog(msg, device.name, "failed"); notify(msg, "error");
    } finally {
      setBusyDeviceId(null); setActionBusy(false);
    }
  };

  const handleDisconnect = async (device: Device) => {
    cancelAutoConnectRef.current = true;
    setActionBusy(true);
    try {
      if (activeStreams.length <= 1) { await backend.stopStreaming(); setActiveStreams([]); }
      else { await backend.removeStreaming(primaryIpOf(device), device.port); setActiveStreams(await backend.listStreaming()); }
      const updatedPc = await backend.getPcAudio().catch(() => null);
      if (updatedPc) setPcAudio(updatedPc);
      appendLog("已断开无线推流并恢复本机声音", device.name);
      notify(`已断开 ${device.name}`);
      live.refresh();
    } catch (err) { notify(errorText(err, "断开音箱失败"), "error"); }
    finally { setActionBusy(false); }
  };

  const handleStopAll = async () => {
    cancelAutoConnectRef.current = true;
    setActionBusy(true);
    try {
      await backend.stopStreaming();
      setActiveStreams([]); setMetronomeActive(false);
      const updatedPc = await backend.getPcAudio().catch(() => null);
      if (updatedPc) setPcAudio(updatedPc);
      appendLog("已停止全部无线推流，切换为仅电脑本机出声");
      notify("已停止无线推流，当前由电脑本机出声");
      live.refresh();
    } catch (err) { notify(errorText(err, "停止推流失败"), "error"); }
    finally { setActionBusy(false); }
  };

  const handleSoundbarVolumeDrag = (pct: number) => {
    const clamped = Math.max(0, Math.min(routing.allow_full_volume ? 100 : 60, pct));
    setVolumePct(clamped);
    const now = Date.now();
    if (now - sbDragAtRef.current >= 100) {
      sbDragAtRef.current = now;
      pushLiveSoundbarVolume({
        pct: clamped, allowFull: routing.allow_full_volume, streaming: activeStreams.length > 0,
        reachable: Boolean(soundbar?.reachable), targetIp: targetSoundbarIp, onSoundbar: setSoundbar,
      });
    }
  };

  const handleSoundbarVolumeCommit = async (pct: number) => {
    sbDragAtRef.current = Date.now();
    try {
      const { clamped, saved } = await commitSoundbarVolume({
        pct, routing, streaming: activeStreams.length > 0,
        reachable: Boolean(soundbar?.reachable), targetIp: targetSoundbarIp, onSoundbar: setSoundbar,
      });
      setVolumePct(clamped); setRouting(saved);
      appendLog(`回音壁主音量已设为 ${clamped}% 并自动记忆`, soundbar?.model ?? "回音壁");
    } catch (err) { notify(errorText(err, "调节回音壁音量失败"), "error"); }
  };

  const handlePcVolumeDrag = (pct: number) => {
    setPcAudio((prev) => ({ ...prev, volume_pct: pct }));
    const now = Date.now();
    if (now - pcDragAtRef.current >= 80) {
      pcDragAtRef.current = now;
      void backend.setPcAudio({ volume_pct: pct }).then(setPcAudio).catch(() => {});
    }
  };

  const handlePcVolumeCommit = async (pct: number) => {
    try { setPcAudio(await backend.setPcAudio({ volume_pct: pct })); }
    catch (err) { notify(errorText(err, "调节电脑本机音量失败"), "error"); }
  };

  const handlePcMuteChange = async (muted: boolean) => {
    try {
      setPcAudio(await backend.setPcAudio({ muted }));
      if (activeStreams.length > 0) setRouting((prev) => ({ ...prev, local_output: muted ? "soundbar_only" : "sync" }));
      notify(muted ? "电脑本机已静音（仅回音壁发声）" : "电脑本机已开启同步发声");
    } catch (err) { notify(errorText(err, "切换电脑静音失败"), "error"); }
  };

  const handleLocalOutputChange = async (output: LocalOutput) => {
    try {
      const saved = await backend.saveRouting({ ...routing, local_output: output });
      setRouting(saved);
      const st = await backend.getPcAudio().catch(() => null);
      if (st) setPcAudio({ ...st, muted: output === "soundbar_only" });
      const label = output === "sync" ? "电脑 + 回音壁 精准同步播放" : "只让回音壁响（电脑静音）";
      appendLog(`已实时切换出声方式：${label}`); notify(`已切换为「${label}」`);
    } catch (err) { notify(errorText(err, "切换出声方式失败"), "error"); }
  };

  const handleSyncDelayDrag = (ms: number) => {
    setRouting((prev) => ({ ...prev, sync_delay_ms: ms }));
    const now = Date.now();
    if (now - syncDragAtRef.current >= 60) {
      syncDragAtRef.current = now;
      void backend.setSyncDelay({ sync_delay_ms: ms, airplay_latency_ms: latencyMs }).catch(() => {});
    }
  };

  const handleSyncDelayCommit = async (ms: number) => {
    try { setRouting(await backend.setSyncDelay({ sync_delay_ms: ms, airplay_latency_ms: latencyMs })); }
    catch (err) { notify(errorText(err, "更新同步延迟失败"), "error"); }
  };

  const handleAutoCalibrate = async (micId?: string | null) => {
    setCalibrating(true);
    try {
      const res = await backend.autoCalibrateSync({ mic_id: micId ?? routing.calibration_mic_id, airplay_latency_ms: latencyMs });
      setRouting(res.config); setLastCalibration(res.report);
      appendLog(res.report.message, res.report.mic_name); notify(res.report.message);
    } catch (err) { notify(errorText(err, "自动声学校准失败"), "error"); }
    finally { setCalibrating(false); }
  };

  const handleToggleMetronome = async (enabled: boolean) => {
    const active = await backend.toggleSyncMetronome(enabled);
    setMetronomeActive(active);
    notify(active ? "已开启双端同步校准节拍声" : "已关闭校准节拍声");
  };

  const handleQuickRouting = async (mode: RoutingMode, ensureExe?: string) => {
    try {
      const exe = ensureExe ?? (mode === "selected_apps" && routing.selected_apps.length === 0 ? "qqmusic.exe" : undefined);
      const saved = await backend.quickMode(mode, exe);
      setRouting(saved);
      if (mode !== "system_all") setRunningApps(await backend.listRunningApps());
      appendLog(`音源已热切换为 ${mode}`, exe ?? "WASAPI");
      notify(mode === "system_all" ? "已切换为：整机全部声音" : mode === "selected_apps" ? `已切换为：仅播已选软件（${saved.selected_apps.map((a) => a.display_name).join("、") || "QQ 音乐"}）` : "已切换为：排除微信等打扰软件");
    } catch (err) { notify(errorText(err, "切换音源模式失败"), "error"); }
  };

  const handleSaveRouting = async (next: DiyRoutingConfig) => {
    const saved = await backend.saveRouting(next);
    setRouting(saved);
    const cap = saved.allow_full_volume ? 100 : 60;
    if (volumePct > cap) setVolumePct(cap);
  };

  const handleSaveSoftwareEq = async (eq: SoftwareEqConfig) => setRouting(await backend.saveSoftwareEq(eq));

  const handleSaveSpeakerChannels = async (ch: SpeakerChannelsConfig) => setRouting(await saveSpeakerChannelsIpc(ch));
  const handleTestSpeakerUnit = async (unit: string) => {
    const msg = await triggerSpeakerUnitTestIpc(unit);
    appendLog(msg, "9.1.4 声道分控"); notify(msg);
  };

  const handleSetStreamQuality = async (q: StreamQualityMode) => {
    const saved = await setStreamQualityIpc(q);
    setRouting(saved);
    const label = qualityPresets.find((p) => p.id === q)?.label ?? q;
    appendLog(`无线推送音质已切换为：${label}`); notify(`无线推送音质已切换：「${label}」`);
  };

  const handleSingleReceiverVolume = async (ip: string, port: number, pct: number) => {
    await setSingleReceiverVolumeIpc(ip, port, pct, routing.allow_full_volume);
    setReceiverVolumes(await fetchReceiverVolumesIpc().catch(() => []));
    notify(`已单独调整音箱 (${ip}) 音量为 ${pct}%`);
  };

  const handleDisconnectReceiver = async (ip: string, port: number) => {
    if (activeStreams.length <= 1) { await handleStopAll(); return; }
    await backend.removeStreaming(ip, port);
    setActiveStreams(await backend.listStreaming());
    setReceiverVolumes(await fetchReceiverVolumesIpc().catch(() => []));
    notify(`已单独断开音箱 ${ip}`);
  };

  const handleApplyTuningPreset = async (presetId: string) => {
    const res = await backend.applyTuningPreset(presetId);
    setRouting(res.config);
    const label = tuningPresets.find((p) => p.id === presetId)?.label ?? presetId;
    appendLog(`已实时切换调音模式：${label}`, "64-bit Biquad DSP");
    notify(`调音模式已实时生效：「${label}」`);
  };

  const handleApplyLatency = async (ms: number) => {
    await backend.confirmLatency(ms); setLatencyMs(ms);
    if (routing.auto_sync_track) {
      const tracked = Math.max(0, Math.min(2000, ms + routing.sync_offset_ms));
      setRouting(await backend.setSyncDelay({ sync_delay_ms: tracked, airplay_latency_ms: ms }));
    }
    const firstDev = devices.find((d) => activeStreams.some((s) => s.ip === primaryIpOf(d)));
    if (firstDev) await backend.patchReceiverPreferences(firstDev.id, { latency_ms: ms });
    appendLog(`无线缓冲目标延迟已更新为 ${ms} ms`);
  };

  const handleSaveAudioOptions = async (next: AudioOptions) => {
    setRouting(await backend.saveRouting({ ...routing, system_device_id: next.device_id }));
    setAudioOptions(next);
    if (activeStreams.length === 0) await backend.saveAudioOptions(next).catch(() => {});
    const updatedPc = await backend.getPcAudio().catch(() => null);
    if (updatedPc) setPcAudio(updatedPc);
    notify("音频捕获声卡设置已实时生效");
  };

  const handleSoundbarCmd = async (cmd: SoundbarCommandPayload): Promise<SoundbarStatus> => {
    const updated = await backend.sendSoundbarCommand({ ...cmd, ip: cmd.ip ?? targetSoundbarIp });
    setSoundbar(updated);
    const streaming = activeStreams.length > 0;
    if (cmd.cmd === "set_volume" || cmd.cmd === "step_volume") {
      const clamped = Math.max(0, Math.min(routing.allow_full_volume ? 100 : 60, updated.volume));
      setVolumePct(clamped); setRouting((prev) => ({ ...prev, saved_hw_volume: clamped }));
      await backend.setStreamVolume(airplayScalarForHwVol(clamped, routing.allow_full_volume), streaming).catch(() => {});
    } else if (cmd.cmd === "set_mute") {
      await backend.setStreamVolume(cmd.muted ? 0 : airplayScalarForHwVol(volumePct, routing.allow_full_volume), streaming).catch(() => {});
    }
    return updated;
  };

  return {
    discoveredRef, devices, activeStreams, setActiveStreams, busyDeviceId, actionBusy,
    streamError, setStreamError, volumePct, setVolumePct, pcAudio, setPcAudio,
    latencyMs, multiDevice, setMultiDevice, autoReconnect, setAutoReconnect,
    localBuffer, setLocalBuffer, audioEndpoints, setAudioEndpoints, audioOptions,
    routing, setRouting, runningApps, setRunningApps, presets, tuningPresets,
    qualityPresets, receiverVolumes, microphones, metronomeActive, calibrating, lastCalibration,
    soundbar, setSoundbar, targetSoundbarIp, setTargetSoundbarIp, sessionStatus,
    diagnosticsJson, setDiagnosticsJson, logs, appendLog, live, syncKnownDevices,
    startDiscoveryScan, refreshSoundbar, handleConnect, handleDisconnect, handleStopAll,
    handleSoundbarVolumeDrag, handleSoundbarVolumeCommit, handlePcVolumeDrag,
    handlePcVolumeCommit, handlePcMuteChange, handleLocalOutputChange,
    handleSyncDelayDrag, handleSyncDelayCommit, handleAutoCalibrate, handleToggleMetronome,
    handleQuickRouting, handleSaveRouting, handleSaveSoftwareEq, handleSaveSpeakerChannels,
    handleTestSpeakerUnit, handleSetStreamQuality, handleSingleReceiverVolume,
    handleDisconnectReceiver, handleApplyTuningPreset,
    handleApplyLatency, handleSaveAudioOptions, handleSoundbarCmd,
  };
}
