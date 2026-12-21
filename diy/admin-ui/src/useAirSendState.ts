import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useLiveResource, useNotify } from "@ankotti/admin-ui";
import {
  DEFAULT_ROUTING,
  airplayScalarForHwVol,
  tryReconnectRememberedDevice,
} from "./airSendHelpers";
import { backend } from "./ipc";
import { PREVIEW_PRESETS, PREVIEW_TUNING_PRESETS } from "./previewMock";
import {
  groupDevices,
  primaryIpOf,
  routesFor,
  type ActivityEntry,
  type AudioEndpoint,
  type AudioOptions,
  type Device,
  type DiyRoutingConfig,
  type LatencyPreset,
  type LocalOutput,
  type PcAudioState,
  type RoutingMode,
  type RunningAudioApp,
  type SessionStatus,
  type SoftwareEqConfig,
  type SoundbarCommandPayload,
  type SoundbarStatus,
  type StreamingInfo,
  type TuningPresetInfo,
} from "./types";

export function useAirSendState() {
  const notify = useNotify();
  const discoveredRef = useRef<Map<string, Device>>(new Map());
  const [devices, setDevices] = useState<Device[]>([]);
  const [activeStreams, setActiveStreams] = useState<StreamingInfo[]>([]);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);

  const [volumePct, setVolumePct] = useState(20);
  const [pcAudio, setPcAudio] = useState<PcAudioState>({
    volume_pct: 40,
    muted: false,
    endpoint_id: "",
  });
  const [latencyMs, setLatencyMs] = useState(320);
  const [multiDevice, setMultiDevice] = useState(true);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [localBuffer, setLocalBuffer] = useState(true);
  const [audioEndpoints, setAudioEndpoints] = useState<AudioEndpoint[]>([]);
  const [audioOptions, setAudioOptions] = useState<AudioOptions>({
    device_id: null,
    mute_local: false,
    legacy_timing: false,
  });

  const [routing, setRouting] = useState<DiyRoutingConfig>(DEFAULT_ROUTING);
  const [runningApps, setRunningApps] = useState<RunningAudioApp[]>([]);
  const [presets, setPresets] = useState<LatencyPreset[]>(PREVIEW_PRESETS);
  const [tuningPresets, setTuningPresets] = useState<TuningPresetInfo[]>(PREVIEW_TUNING_PRESETS);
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
          actor: "控制台",
          summary,
          target,
          result,
          detail,
        },
        ...prev.slice(0, 99),
      ]);
    },
    [],
  );

  const syncKnownDevices = useCallback(() => {
    const grouped = [...groupDevices(discoveredRef.current).values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    setDevices(grouped);
  }, []);

  const live = useLiveResource<{ streams: StreamingInfo[]; session: SessionStatus }>(
    "airsend-live-streams",
    async () => {
      const [streams, session] = await Promise.all([
        backend.listStreaming(),
        backend.getSessionStatus().catch(() => ({ generation: 0, mute_status: "off", group_mode: false })),
      ]);
      return { streams, session };
    },
    { intervalMs: 3000 },
  );

  useEffect(() => {
    if (!live.data) return;
    setActiveStreams(live.data.streams);
    setSessionStatus(live.data.session);
  }, [live.data]);

  const startDiscoveryScan = useCallback(async () => {
    discoveredRef.current.clear();
    syncKnownDevices();
    return backend.startDiscovery(
      (dev) => {
        discoveredRef.current.set(dev.id, dev);
        syncKnownDevices();
      },
      (removedId) => {
        discoveredRef.current.delete(removedId);
        syncKnownDevices();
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
      void backend
        .getSoundbarStatus(targetSoundbarIp)
        .then((sb) => {
          if (sb.reachable) {
            setSoundbar(sb);
            const cap = routing.allow_full_volume ? 100 : 60;
            setVolumePct(Math.min(cap, Math.max(0, sb.volume)));
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [targetSoundbarIp, routing.allow_full_volume]);

  useEffect(() => {
    let cleanupDiscovery: (() => void) | undefined;
    let cleanupEvents: (() => void) | undefined;
    let cancelled = false;

    const init = async () => {
      cleanupDiscovery = await startDiscoveryScan();
      cleanupEvents = await backend.subscribeEvents({
        onAirPlayError: (payload) => {
          const msg = `无线推流链路中断 (${payload.code})`;
          setStreamError(msg);
          appendLog(msg, "AirPlay 2", "failed");
          live.refresh();
        },
        onSession: (payload) => {
          if (payload.code === "streaming") setStreamError(null);
          live.refresh();
        },
        onRoutingChanged: () => {
          void backend.getDiyState().then((st) => {
            setRouting(st.config);
            setRunningApps(st.running_apps);
            if (st.pc_audio) setPcAudio(st.pc_audio);
          });
        },
        onSoundbarUpdated: (sb) => setSoundbar(sb),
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

      setLatencyMs(lat);
      setMultiDevice(multi);
      setLocalBuffer(buf);
      setAudioEndpoints(endpoints);
      setAudioOptions(opts);
      setRouting(diy.config);
      setRunningApps(diy.running_apps);
      if (diy.latency_presets.length > 0) setPresets(diy.latency_presets);
      if (diy.tuning_presets?.length) setTuningPresets(diy.tuning_presets);
      if (diy.pc_audio) setPcAudio(diy.pc_audio);
      setActiveStreams(streams);
      if (sb) {
        setSoundbar(sb);
        setTargetSoundbarIp(sb.ip);
      }
      const cap = diy.config.allow_full_volume ? 100 : 60;
      const remembered = Math.max(0, Math.min(cap, diy.config.saved_hw_volume ?? 20));
      setVolumePct(remembered);
      appendLog("音频控制台初始化完成", sb?.model ?? "本机 WASAPI");

      if (streams.length === 0) {
        try {
          const res = await tryReconnectRememberedDevice({
            discovered: discoveredRef.current,
            syncKnownDevices,
            defaultLat: lat,
            rememberedVol: remembered,
            allowFull: diy.config.allow_full_volume,
            isCancelled: () => cancelled,
            onTargetIp: setTargetSoundbarIp,
            onBusy: setBusyDeviceId,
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
    return () => {
      cancelled = true;
      cleanupDiscovery?.();
      cleanupEvents?.();
    };
  }, []);

  const handleConnect = async (device: Device) => {
    setActionBusy(true);
    setBusyDeviceId(device.id);
    setStreamError(null);
    try {
      const ip = primaryIpOf(device);
      await refreshSoundbar(ip).catch(() => undefined);
      const prefs = await backend.getReceiverPreferences(device.id).catch(() => null);
      const useLat = prefs?.latency_ms ?? latencyMs;
      const cap = routing.allow_full_volume ? 100 : 60;
      const memVol = Math.max(0, Math.min(cap, routing.saved_hw_volume ?? volumePct));
      const useVol = airplayScalarForHwVol(memVol, routing.allow_full_volume);
      const route = routesFor(discoveredRef.current, device)[0] ?? device;
      const append = multiDevice && activeStreams.length > 0;

      await backend.startStreaming({
        deviceId: route.id,
        ip,
        port: route.port,
        name: device.name,
        volume: useVol,
        latencyMs: useLat,
        append,
      });
      await backend.patchReceiverPreferences(device.id, { volume: useVol }).catch(() => {});
      await backend.saveLastDevice({ ip, port: route.port, name: device.name });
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
      setStreamError(msg);
      appendLog(msg, device.name, "failed");
      notify(msg, "error");
    } finally {
      setBusyDeviceId(null);
      setActionBusy(false);
    }
  };

  const handleDisconnect = async (device: Device) => {
    setActionBusy(true);
    try {
      const ip = primaryIpOf(device);
      if (activeStreams.length <= 1) {
        await backend.stopStreaming();
        setActiveStreams([]);
      } else {
        await backend.removeStreaming(ip, device.port);
        setActiveStreams(await backend.listStreaming());
      }
      const updatedPc = await backend.getPcAudio().catch(() => null);
      if (updatedPc) setPcAudio(updatedPc);
      appendLog("已断开无线推流并恢复本机声音", device.name);
      notify(`已断开 ${device.name}`);
      live.refresh();
    } catch (err) {
      notify(errorText(err, "断开音箱失败"), "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleStopAll = async () => {
    setActionBusy(true);
    try {
      await backend.stopStreaming();
      setActiveStreams([]);
      const updatedPc = await backend.getPcAudio().catch(() => null);
      if (updatedPc) setPcAudio(updatedPc);
      appendLog("已停止全部无线推流，切换为仅电脑本机出声");
      notify("已停止无线推流，当前由电脑本机出声");
      live.refresh();
    } catch (err) {
      notify(errorText(err, "停止推流失败"), "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleSoundbarVolumeCommit = async (pct: number) => {
    const cap = routing.allow_full_volume ? 100 : 60;
    const clamped = Math.max(0, Math.min(cap, pct));
    setVolumePct(clamped);
    try {
      if (soundbar?.reachable || targetSoundbarIp) {
        const sb = await backend.sendSoundbarCommand({
          cmd: "set_volume",
          volume: clamped,
          ip: targetSoundbarIp,
        });
        setSoundbar(sb);
      }
      const saved = await backend.saveRouting({ ...routing, saved_hw_volume: clamped });
      setRouting(saved);
      await backend
        .setStreamVolume(airplayScalarForHwVol(clamped, routing.allow_full_volume), false)
        .catch(() => {});
      appendLog(`回音壁主音量已设为 ${clamped}% 并自动记忆`, soundbar?.model ?? "回音壁");
    } catch (err) {
      notify(errorText(err, "调节回音壁音量失败"), "error");
    }
  };

  const handlePcVolumeCommit = async (pct: number) => {
    try {
      const st = await backend.setPcAudio({ volume_pct: pct });
      setPcAudio(st);
    } catch (err) {
      notify(errorText(err, "调节电脑本机音量失败"), "error");
    }
  };

  const handlePcMuteChange = async (muted: boolean) => {
    try {
      const st = await backend.setPcAudio({ muted });
      setPcAudio(st);
      if (activeStreams.length > 0) {
        setRouting((prev) => ({ ...prev, local_output: muted ? "soundbar_only" : "sync" }));
      }
      notify(muted ? "电脑本机已静音（仅回音壁发声）" : "电脑本机已开启声音");
    } catch (err) {
      notify(errorText(err, "切换电脑静音失败"), "error");
    }
  };

  const handleLocalOutputChange = async (output: LocalOutput) => {
    try {
      const saved = await backend.saveRouting({ ...routing, local_output: output });
      setRouting(saved);
      const st = await backend.setPcAudio({ muted: output === "soundbar_only" }).catch(() => null);
      if (st) setPcAudio(st);
      const label = output === "sync" ? "电脑 + 回音壁 同时播放" : "只让回音壁响（电脑静音）";
      appendLog(`已实时切换出声方式：${label}`);
      notify(`已切换为「${label}」`);
    } catch (err) {
      notify(errorText(err, "切换出声方式失败"), "error");
    }
  };

  const handleQuickRouting = async (mode: RoutingMode, ensureExe?: string) => {
    try {
      const exe =
        ensureExe ??
        (mode === "selected_apps" && routing.selected_apps.length === 0 ? "qqmusic.exe" : undefined);
      const saved = await backend.quickMode(mode, exe);
      setRouting(saved);
      if (mode !== "system_all") setRunningApps(await backend.listRunningApps());
      appendLog(`音源已热切换为 ${mode}`, exe ?? "WASAPI");
      notify(
        mode === "system_all"
          ? "已切换为：整机全部声音"
          : mode === "selected_apps"
            ? `已切换为：仅播已选软件（${saved.selected_apps.map((a) => a.display_name).join("、") || "QQ 音乐"}）`
            : "已切换为：排除微信等打扰软件",
      );
    } catch (err) {
      notify(errorText(err, "切换音源模式失败"), "error");
    }
  };

  const handleSaveRouting = async (next: DiyRoutingConfig) => {
    const saved = await backend.saveRouting(next);
    setRouting(saved);
    const cap = saved.allow_full_volume ? 100 : 60;
    if (volumePct > cap) setVolumePct(cap);
  };

  const handleSaveSoftwareEq = async (eq: SoftwareEqConfig) => {
    const saved = await backend.saveSoftwareEq(eq);
    setRouting(saved);
  };

  const handleApplyTuningPreset = async (presetId: string) => {
    const res = await backend.applyTuningPreset(presetId, targetSoundbarIp);
    setRouting(res.config);
    if (res.soundbar?.reachable) setSoundbar(res.soundbar);
    const label = tuningPresets.find((p) => p.id === presetId)?.label ?? presetId;
    appendLog(`已应用调音模式：${label}`, res.soundbar?.model ?? "实时数字 DSP");
    notify(`已切换调音模式：「${label}」`);
  };

  const handleApplyLatency = async (ms: number) => {
    await backend.confirmLatency(ms);
    setLatencyMs(ms);
    const firstDev = devices.find((d) => activeStreams.some((s) => s.ip === primaryIpOf(d)));
    if (firstDev) await backend.patchReceiverPreferences(firstDev.id, { latency_ms: ms });
    appendLog(`无线缓冲目标延迟已更新为 ${ms} ms`);
  };

  const handleSaveAudioOptions = async (next: AudioOptions) => {
    const savedRouting = await backend.saveRouting({
      ...routing,
      system_device_id: next.device_id,
    });
    setRouting(savedRouting);
    setAudioOptions(next);
    if (activeStreams.length === 0) {
      await backend.saveAudioOptions(next).catch(() => {});
    }
    const updatedPc = await backend.getPcAudio().catch(() => null);
    if (updatedPc) setPcAudio(updatedPc);
    notify("音频捕获声卡设置已实时生效");
  };

  const handleSoundbarCmd = async (cmd: SoundbarCommandPayload): Promise<SoundbarStatus> => {
    const updated = await backend.sendSoundbarCommand({ ...cmd, ip: cmd.ip ?? targetSoundbarIp });
    setSoundbar(updated);
    if (cmd.cmd === "set_volume" || cmd.cmd === "step_volume") {
      const cap = routing.allow_full_volume ? 100 : 60;
      const clamped = Math.max(0, Math.min(cap, updated.volume));
      setVolumePct(clamped);
      setRouting((prev) => ({ ...prev, saved_hw_volume: clamped }));
      await backend
        .setStreamVolume(airplayScalarForHwVol(clamped, routing.allow_full_volume), false)
        .catch(() => {});
    }
    return updated;
  };

  return {
    discoveredRef, devices, activeStreams, setActiveStreams, busyDeviceId, actionBusy,
    streamError, setStreamError, volumePct, setVolumePct, pcAudio, setPcAudio,
    latencyMs, multiDevice, setMultiDevice, autoReconnect, setAutoReconnect,
    localBuffer, setLocalBuffer, audioEndpoints, setAudioEndpoints, audioOptions,
    routing, setRouting, runningApps, setRunningApps, presets, tuningPresets,
    soundbar, setSoundbar, targetSoundbarIp, setTargetSoundbarIp, sessionStatus,
    diagnosticsJson, setDiagnosticsJson, logs, appendLog, live, syncKnownDevices,
    startDiscoveryScan, refreshSoundbar, handleConnect, handleDisconnect, handleStopAll,
    handleSoundbarVolumeCommit, handlePcVolumeCommit, handlePcMuteChange,
    handleLocalOutputChange, handleQuickRouting, handleSaveRouting, handleSaveSoftwareEq,
    handleApplyTuningPreset, handleApplyLatency, handleSaveAudioOptions, handleSoundbarCmd,
  };
}
