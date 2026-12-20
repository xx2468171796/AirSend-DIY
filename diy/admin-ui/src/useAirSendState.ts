import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useLiveResource, useNotify } from "@ankotti/admin-ui";
import { backend } from "./ipc";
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
  type RoutingMode,
  type RunningAudioApp,
  type SessionStatus,
  type SoundbarCommandPayload,
  type SoundbarStatus,
  type StreamingInfo,
} from "./types";

const DEFAULT_ROUTING: DiyRoutingConfig = {
  version: 1,
  mode: "system_all",
  selected_apps: [{ exe_name: "QQMusic.exe", label: "QQ 音乐" }],
  excluded_apps: [{ exe_name: "WeChat.exe", label: "微信" }],
  ultra_low_local_buffer: true,
};

interface LiveSnapshot {
  fetchedAt: number;
  activeStreams: StreamingInfo[];
  sessionStatus: SessionStatus;
  soundbar: SoundbarStatus;
  runningApps: RunningAudioApp[];
}

export function useAirSendState() {
  const notify = useNotify();
  const discoveredRef = useRef<Map<string, Device>>(new Map());
  const [devices, setDevices] = useState<Device[]>([]);
  const [activeStreams, setActiveStreams] = useState<StreamingInfo[]>([]);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);

  const [volumePct, setVolumePct] = useState(36);
  const [latencyMs, setLatencyMs] = useState(80);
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
  const [presets, setPresets] = useState<LatencyPreset[]>([]);
  const [soundbar, setSoundbar] = useState<SoundbarStatus | undefined>(undefined);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus | undefined>(undefined);
  const [diagnosticsJson, setDiagnosticsJson] = useState("");
  const [targetSoundbarIp, setTargetSoundbarIp] = useState<string | undefined>(undefined);

  const [logs, setLogs] = useState<ActivityEntry[]>(() => [
    {
      id: "boot",
      at: Date.now(),
      actor: "AirSend-DIY",
      summary: "已初始化无线无损音频引擎与 IEEE 1588 gPTP 硬件时钟服务",
      target: "本机 WASAPI · AirPlay 2",
      result: "ok",
    },
  ]);

  const appendLog = useCallback(
    (summary: string, target: string, result: ActivityEntry["result"] = "ok", detail?: string) => {
      setLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          at: Date.now(),
          actor: "本机控制台",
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
    const grouped = [...groupDevices(discoveredRef.current, false).values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    setDevices(grouped);
  }, []);

  const live = useLiveResource<LiveSnapshot>(
    `airsend-live:${targetSoundbarIp ?? "auto"}`,
    async () => {
      const [streams, session, sb, apps] = await Promise.all([
        backend.listStreaming(),
        backend.getSessionStatus(),
        backend.getSoundbarStatus(targetSoundbarIp),
        backend.listRunningApps(),
      ]);
      return {
        fetchedAt: Date.now(),
        activeStreams: streams,
        sessionStatus: session,
        soundbar: sb,
        runningApps: apps,
      };
    },
    { intervalMs: 3000, dataTime: (d) => d.fetchedAt },
  );

  useEffect(() => {
    if (!live.data) return;
    setActiveStreams(live.data.activeStreams);
    setSessionStatus(live.data.sessionStatus);
    setSoundbar(live.data.soundbar);
    setRunningApps(live.data.runningApps);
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

  useEffect(() => {
    let cleanupDiscovery: (() => void) | undefined;
    let cleanupEvents: (() => void) | undefined;
    let cancelled = false;

    const init = async () => {
      cleanupDiscovery = await startDiscoveryScan();
      cleanupEvents = await backend.subscribeEvents({
        onAirPlayError: (payload) => {
          const msg = `AirPlay 会话异常 (${payload.code})`;
          setStreamError(msg);
          appendLog(msg, "AirPlay 2 实时链路", "failed");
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
          });
        },
        onSoundbarUpdated: (sb) => setSoundbar(sb),
      });

      const [vol, lat, multi, buf, endpoints, opts, diy, streams, diag] = await Promise.all([
        backend.getVolume(),
        backend.getLatency(),
        backend.getMultiDevice(),
        backend.getLocalBuffer(),
        backend.listAudioOutputs(),
        backend.getAudioOptions(),
        backend.getDiyState(),
        backend.listStreaming(),
        backend.exportDiagnostics().catch(() => ""),
      ]);
      if (cancelled) return;

      setVolumePct(Math.round(Math.max(0, Math.min(1, vol)) * 100));
      setLatencyMs(lat);
      setMultiDevice(multi);
      setLocalBuffer(buf);
      setAudioEndpoints(endpoints);
      setAudioOptions(opts);
      setRouting(diy.config);
      setRunningApps(diy.running_apps);
      setPresets(diy.latency_presets);
      setActiveStreams(streams);
      setDiagnosticsJson(diag);

      if (streams.length === 0) {
        const last = await backend.getLastDevice().catch(() => null);
        if (last && !cancelled) {
          setTargetSoundbarIp(last.ip);
          const deadline = Date.now() + 4500;
          let found: Device | undefined;
          while (!found && Date.now() < deadline && !cancelled) {
            found = [...groupDevices(discoveredRef.current, false).values()].find((d) =>
              d.addresses.includes(last.ip),
            );
            if (!found) await new Promise((r) => setTimeout(r, 250));
          }
          if (!found && !cancelled) {
            found = await backend.addManualDevice(last.ip, last.port, last.name).catch(() => undefined);
            if (found) {
              discoveredRef.current.set(found.id, found);
              syncKnownDevices();
            }
          }
          if (found && !cancelled) {
            const prefs = await backend.getReceiverPreferences(found.id).catch(() => null);
            if (prefs) {
              setAutoReconnect(prefs.reconnect);
              setVolumePct(Math.round(prefs.volume * 100));
              setLatencyMs(prefs.latency_ms);
            }
            const route = routesFor(discoveredRef.current, found)[0] ?? found;
            try {
              setBusyDeviceId(found.id);
              const started = await backend.startStreaming({
                deviceId: route.id,
                ip: last.ip,
                port: route.port,
                name: found.name,
                volume: prefs?.volume ?? vol,
                latencyMs: prefs?.latency_ms ?? lat,
              });
              setActiveStreams([started]);
              appendLog(
                `已自动重连并启动无损推流 (${prefs?.latency_ms ?? lat} ms)`,
                `${found.name} (${last.ip}:${route.port})`,
              );
            } catch (err) {
              setStreamError(errorText(err, "自动重连上次音箱失败"));
            } finally {
              setBusyDeviceId(null);
            }
          }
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
      const append = multiDevice && activeStreams.length > 0;
      const prefs = await backend.getReceiverPreferences(device.id).catch(() => null);
      const candidates = routesFor(discoveredRef.current, device);
      let lastErr: unknown = new Error("未找到可用的 IPv4 音箱路由地址");
      for (const route of candidates) {
        const ip = primaryIpOf(route);
        if (!ip) continue;
        try {
          const useVol = prefs?.volume ?? volumePct / 100;
          const useLat = append ? latencyMs : (prefs?.latency_ms ?? latencyMs);
          await backend.startStreaming({
            deviceId: route.id,
            ip,
            port: route.port,
            name: device.name,
            volume: useVol,
            latencyMs: useLat,
            append,
          });
          await backend.saveLastDevice({ ip, port: route.port, name: device.name });
          setTargetSoundbarIp(ip);
          if (!append && prefs) {
            setVolumePct(Math.round(prefs.volume * 100));
            setLatencyMs(prefs.latency_ms);
            setAutoReconnect(prefs.reconnect);
          }
          setActiveStreams(await backend.listStreaming());
          appendLog(`已建立 AirPlay 2 无损推流 (${useLat} ms)`, `${device.name} (${ip}:${route.port})`);
          notify(`正在向 ${device.name} 无损推流`);
          live.refresh();
          return;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr;
    } catch (err) {
      const msg = errorText(err, "连接音箱启动推流失败");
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
      if (activeStreams.length > 1) await backend.removeStreaming(ip, device.port);
      else await backend.stopStreaming();
      setActiveStreams(await backend.listStreaming());
      appendLog("已手动断开音箱推流", `${device.name} (${ip}:${device.port})`);
      notify(`已断开 ${device.name}`);
      live.refresh();
    } catch (err) {
      notify(errorText(err, "断开推流失败"), "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleStopAll = async () => {
    setActionBusy(true);
    try {
      await backend.stopStreaming();
      setActiveStreams([]);
      appendLog("已停止全部无线推流会话", "全部活跃音箱");
      notify("已停止无线推流");
      live.refresh();
    } catch (err) {
      notify(errorText(err, "停止推流失败"), "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleVolumeCommit = async (pct: number) => {
    const ratio = Math.max(0, Math.min(1, pct / 100));
    setVolumePct(pct);
    try {
      await backend.setStreamVolume(ratio, activeStreams.length > 0);
      const firstDev = devices.find((d) => activeStreams.some((s) => s.ip === primaryIpOf(d)));
      if (firstDev) await backend.patchReceiverPreferences(firstDev.id, { volume: ratio });
    } catch (err) {
      notify(errorText(err, "调节推流音量失败"), "error");
    }
  };

  const handleQuickRouting = async (mode: RoutingMode) => {
    try {
      const saved = await backend.quickMode(mode, mode === "selected_apps" ? "QQMusic.exe" : undefined);
      setRouting(saved);
      appendLog(`音源分流已实时热切换为「${mode}」`, "WASAPI HotSwitchCapture");
      notify("音源分流模式已实时切换（不断连）");
    } catch (err) {
      notify(errorText(err, "切换音源模式失败"), "error");
    }
  };

  const handleSaveRouting = async (next: DiyRoutingConfig) => {
    try {
      const saved = await backend.saveRouting(next);
      setRouting(saved);
      appendLog("已更新应用级音源分流配置并热生效", `模式: ${saved.mode}`);
      notify("音源分流规则已实时生效");
    } catch (err) {
      notify(errorText(err, "保存音源配置失败"), "error");
    }
  };

  const handleSaveAudioOptions = async (next: AudioOptions) => {
    try {
      await backend.saveAudioOptions(next);
      setAudioOptions(next);
      appendLog(
        "已更新声卡捕获端点与时钟选项",
        `本机静音: ${next.mute_local ? "开" : "关"} · 时钟: ${next.legacy_timing ? "NTP" : "gPTP"}`,
      );
      notify("声卡捕获与时钟配置已保存");
    } catch (err) {
      notify(errorText(err, "保存音频选项失败"), "error");
    }
  };

  const handleApplyLatency = async (ms: number) => {
    setActionBusy(true);
    try {
      await backend.confirmLatency(ms);
      setLatencyMs(ms);
      const firstDev = devices.find((d) => activeStreams.some((s) => s.ip === primaryIpOf(d)));
      if (firstDev) await backend.patchReceiverPreferences(firstDev.id, { latency_ms: ms });
      appendLog(`已重协商无线缓冲延迟为 ${ms} ms`, "AirPlay 2 实时链路");
      live.refresh();
    } finally {
      setActionBusy(false);
    }
  };

  const handleSoundbarCmd = async (cmd: SoundbarCommandPayload): Promise<SoundbarStatus> => {
    const updated = await backend.sendSoundbarCommand({ ...cmd, ip: cmd.ip ?? targetSoundbarIp });
    setSoundbar(updated);
    appendLog(`已下发回音壁硬件控制指令 (${cmd.cmd})`, `${updated.model} (${updated.ip}:8080)`);
    return updated;
  };

  return {
    discoveredRef,
    devices,
    activeStreams,
    busyDeviceId,
    actionBusy,
    streamError,
    setStreamError,
    volumePct,
    setVolumePct,
    latencyMs,
    multiDevice,
    setMultiDevice,
    autoReconnect,
    setAutoReconnect,
    localBuffer,
    setLocalBuffer,
    audioEndpoints,
    setAudioEndpoints,
    audioOptions,
    routing,
    setRouting,
    runningApps,
    setRunningApps,
    presets,
    soundbar,
    setSoundbar,
    sessionStatus,
    diagnosticsJson,
    setDiagnosticsJson,
    targetSoundbarIp,
    setTargetSoundbarIp,
    logs,
    live,
    appendLog,
    syncKnownDevices,
    startDiscoveryScan,
    handleConnect,
    handleDisconnect,
    handleStopAll,
    handleVolumeCommit,
    handleQuickRouting,
    handleSaveRouting,
    handleSaveAudioOptions,
    handleApplyLatency,
    handleSoundbarCmd,
  };
}
