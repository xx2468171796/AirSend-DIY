import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useLiveResource, useNotify } from "@ankotti/admin-ui";
import { backend } from "./ipc";
import {
  groupDevices,
  primaryIpOf,
  routesFor,
  type AppTarget,
  type AudioEndpoint,
  type AudioOptions,
  type Device,
  type DiyRoutingConfig,
  type LocalOutput,
  type RoutingMode,
  type RunningAudioApp,
  type SoundbarCommandPayload,
  type SoundbarStatus,
  type StreamingInfo,
} from "./types";

const DEFAULT_ROUTING: DiyRoutingConfig = {
  mode: "system_all",
  selected_apps: [{ exe_name: "qqmusic.exe", display_name: "QQ 音乐" }],
  excluded_apps: [
    { exe_name: "wechat.exe", display_name: "微信" },
    { exe_name: "weixin.exe", display_name: "微信新版" },
  ],
  ultra_low_local_buffer: true,
  system_device_id: null,
  local_output: "soundbar_only",
  sync_delay_ms: 100,
};

export function useAirSendState() {
  const notify = useNotify();
  const discoveredRef = useRef<Map<string, Device>>(new Map());
  const [devices, setDevices] = useState<Device[]>([]);
  const [activeStreams, setActiveStreams] = useState<StreamingInfo[]>([]);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);

  // 回音壁直控不可用时的无线兜底音量，启动默认 25%，仍受 60% 上限约束。
  const [fallbackVolumePct, setFallbackVolumePct] = useState(25);
  const [latencyMs, setLatencyMs] = useState(100);
  const [audioEndpoints, setAudioEndpoints] = useState<AudioEndpoint[]>([]);
  const [audioOptions, setAudioOptions] = useState<AudioOptions>({
    device_id: null,
    mute_local: false,
    legacy_timing: false,
  });

  const [routing, setRouting] = useState<DiyRoutingConfig>(DEFAULT_ROUTING);
  const [runningApps, setRunningApps] = useState<RunningAudioApp[]>([]);
  const [soundbar, setSoundbar] = useState<SoundbarStatus | undefined>(undefined);
  const [targetSoundbarIp, setTargetSoundbarIp] = useState<string | undefined>(undefined);

  const syncKnownDevices = useCallback(() => {
    const grouped = [...groupDevices(discoveredRef.current).values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    setDevices(grouped);
  }, []);

  // Lightweight in-memory stream check only — zero process scanning or HTTP polling during playback!
  const live = useLiveResource<StreamingInfo[]>(
    "airsend-active-streams",
    () => backend.listStreaming(),
    { intervalMs: 3000 },
  );

  useEffect(() => {
    if (live.data) setActiveStreams(live.data);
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

  const refreshApps = useCallback(async () => {
    const apps = await backend.listRunningApps();
    setRunningApps(apps);
  }, []);

  const refreshSoundbar = useCallback(
    async (ip?: string) => {
      if (ip) setTargetSoundbarIp(ip);
      const sb = await backend.getSoundbarStatus(ip ?? targetSoundbarIp);
      setSoundbar(sb);
      return sb;
    },
    [targetSoundbarIp],
  );

  // 手机遥控器、机身按键和电脑都可能改变真实音量。
  // 持续读取回音壁状态，让电脑滑块始终显示机身当前值。
  useEffect(() => {
    if (!targetSoundbarIp) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const sb = await backend.getSoundbarStatus(targetSoundbarIp);
        if (!cancelled && sb.reachable) {
          setSoundbar(sb);
          setFallbackVolumePct(Math.min(60, Math.max(0, sb.volume)));
        }
      } catch {
        // 回音壁暂时离线时保留最后一次已知状态，下一轮继续尝试。
      }
    };
    void poll();
    // admin-ui-audit-ignore short-poll: 回音壁音量可被手机和机身按键改变，每 4 秒同步一次并避免高频请求冲击回音壁 CPU。
    const timer = window.setInterval(() => void poll(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [targetSoundbarIp]);

  useEffect(() => {
    let cleanupDiscovery: (() => void) | undefined;
    let cleanupEvents: (() => void) | undefined;
    let cancelled = false;

    const init = async () => {
      cleanupDiscovery = await startDiscoveryScan();
      cleanupEvents = await backend.subscribeEvents({
        onAirPlayError: (payload) => {
          setStreamError(`连接中断 (${payload.code})，请点「连接播放」重试`);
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

      const [vol, lat, endpoints, opts, diy, streams, sb] = await Promise.all([
        backend.getVolume(),
        backend.getLatency(),
        backend.listAudioOutputs(),
        backend.getAudioOptions(),
        backend.getDiyState(),
        backend.listStreaming(),
        backend.getSoundbarStatus().catch(() => undefined),
      ]);
      if (cancelled) return;

      setLatencyMs(lat);
      setAudioEndpoints(endpoints);
      setAudioOptions(opts);
      setRouting(diy.config);
      setRunningApps(diy.running_apps);
      setActiveStreams(streams);
      if (sb) setSoundbar(sb);
      setFallbackVolumePct(Math.round(Math.max(0.1, Math.min(1, vol)) * 100));

      if (streams.length === 0) {
        const last = await backend.getLastDevice().catch(() => null);
        if (last && !cancelled) {
          setTargetSoundbarIp(last.ip);
          const deadline = Date.now() + 4000;
          let found: Device | undefined;
          while (!found && Date.now() < deadline && !cancelled) {
            found = [...groupDevices(discoveredRef.current).values()].find((d) =>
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
            const useLat = prefs?.latency_ms ?? lat;
            setLatencyMs(useLat);
            const route = routesFor(discoveredRef.current, found)[0] ?? found;
            try {
              setBusyDeviceId(found.id);
              // 回音壁可直控时由后端按机身音量（默认 25）换算无线音量，这里只给兜底值
              const useVol = Math.min(0.6, prefs?.volume ?? 0.25);
              const started = await backend.startStreaming({
                deviceId: route.id,
                ip: last.ip,
                port: route.port,
                name: found.name,
                volume: useVol,
                latencyMs: useLat,
              });
              setActiveStreams([started]);
              void refreshSoundbar(last.ip).catch(() => {});
            } catch (err) {
              setStreamError(errorText(err, "自动重连回音壁失败"));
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
      const ip = primaryIpOf(device);
      const sb = await refreshSoundbar(ip).catch(() => undefined);
      const prefs = await backend.getReceiverPreferences(device.id).catch(() => null);
      const useLat = prefs?.latency_ms ?? latencyMs;
      const useVol = sb?.reachable ? 0.25 : (prefs?.volume ?? fallbackVolumePct / 100);
      const route = routesFor(discoveredRef.current, device)[0] ?? device;

      await backend.startStreaming({
        deviceId: route.id,
        ip,
        port: route.port,
        name: device.name,
        volume: useVol,
        latencyMs: useLat,
      });
      await backend.saveLastDevice({ ip, port: route.port, name: device.name });
      setTimeout(() => void refreshSoundbar(ip).catch(() => {}), 3600);
      setLatencyMs(useLat);
      setActiveStreams(await backend.listStreaming());
      notify(`已连接 ${device.name}`);
      live.refresh();
    } catch (err) {
      const msg = errorText(err, "连接回音壁失败");
      setStreamError(msg);
      notify(msg, "error");
    } finally {
      setBusyDeviceId(null);
      setActionBusy(false);
    }
  };

  const handleStopAll = async () => {
    setActionBusy(true);
    try {
      await backend.stopStreaming();
      setActiveStreams([]);
      notify("已停止无线播放");
      live.refresh();
    } catch (err) {
      notify(errorText(err, "停止播放失败"), "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleModeChange = async (mode: RoutingMode) => {
    try {
      const saved = await backend.quickMode(mode, mode === "selected_apps" ? "qqmusic.exe" : undefined);
      setRouting(saved);
      if (mode !== "system_all") void refreshApps();
    } catch (err) {
      notify(errorText(err, "切换声音来源失败"), "error");
    }
  };

  const handleAppChipsChange = async (exes: string[], knownMap: ReadonlyMap<string, string>) => {
    const targets: AppTarget[] = exes.map((exe) => ({
      exe_name: exe,
      display_name: knownMap.get(exe) ?? exe.replace(/\.exe$/i, ""),
    }));
    const next: DiyRoutingConfig =
      routing.mode === "selected_apps"
        ? { ...routing, selected_apps: targets }
        : { ...routing, excluded_apps: targets };
    try {
      const saved = await backend.saveRouting(next);
      setRouting(saved);
    } catch (err) {
      notify(errorText(err, "更新软件名单失败"), "error");
    }
  };

  const handleAddCustomApp = async (rawExe: string) => {
    const exe = rawExe.trim().toLowerCase().endsWith(".exe")
      ? rawExe.trim().toLowerCase()
      : `${rawExe.trim().toLowerCase()}.exe`;
    const target: AppTarget = { exe_name: exe, display_name: rawExe.trim().replace(/\.exe$/i, "") };
    const next: DiyRoutingConfig =
      routing.mode === "exclude_apps"
        ? {
            ...routing,
            excluded_apps: [...routing.excluded_apps.filter((a) => a.exe_name !== exe), target],
          }
        : {
            ...routing,
            mode: "selected_apps",
            selected_apps: [...routing.selected_apps.filter((a) => a.exe_name !== exe), target],
          };
    const saved = await backend.saveRouting(next);
    setRouting(saved);
    notify(`已添加 ${target.display_name}`);
  };

  const handleApplyLatency = async (ms: number) => {
    if (ms === latencyMs) return;
    setActionBusy(true);
    try {
      await backend.confirmLatency(ms);
      setLatencyMs(ms);
      const firstDev = devices.find((d) => activeStreams.some((s) => s.ip === primaryIpOf(d)));
      if (firstDev) await backend.patchReceiverPreferences(firstDev.id, { latency_ms: ms });
      notify(`无线延迟已切换为 ${ms} ms`);
    } catch (err) {
      notify(errorText(err, "切换延迟失败"), "error");
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveAudioOptions = async (next: AudioOptions) => {
    try {
      await backend.saveAudioOptions(next);
      setAudioOptions(next);
    } catch (err) {
      notify(errorText(err, "保存音频设置失败"), "error");
    }
  };

  const handleSoundbarCmd = async (cmd: SoundbarCommandPayload): Promise<SoundbarStatus> => {
    const updated = await backend.sendSoundbarCommand({ ...cmd, ip: cmd.ip ?? targetSoundbarIp });
    setSoundbar(updated);
    return updated;
  };

  const handleFallbackVolume = async (pct: number) => {
    setFallbackVolumePct(pct);
    await backend.setStreamVolume(Math.max(0, Math.min(1, pct / 100)), activeStreams.length > 0);
  };

  /** 谁来响：只回音壁（电脑静音）/ 电脑+回音壁同步 */
  const handleLocalOutput = async (output: LocalOutput) => {
    try {
      const saved = await backend.saveRouting({ ...routing, local_output: output });
      setRouting(saved);
      const muteLocal = output === "soundbar_only";
      if (audioOptions.mute_local !== muteLocal) {
        await backend.saveAudioOptions({ ...audioOptions, mute_local: muteLocal });
        setAudioOptions({ ...audioOptions, mute_local: muteLocal });
      }
      notify(output === "sync" ? "电脑音箱和回音壁一起响（同步）" : "只让回音壁响，电脑已静音");
    } catch (err) {
      notify(errorText(err, "切换出声设备失败"), "error");
    }
  };

  const handleSyncDelay = async (ms: number) => {
    try {
      const saved = await backend.saveRouting({ ...routing, sync_delay_ms: ms });
      setRouting(saved);
    } catch (err) {
      notify(errorText(err, "保存同步校准失败"), "error");
    }
  };

  return {
    discoveredRef,
    devices,
    activeStreams,
    busyDeviceId,
    actionBusy,
    streamError,
    setStreamError,
    fallbackVolumePct,
    setFallbackVolumePct,
    latencyMs,
    audioEndpoints,
    audioOptions,
    routing,
    runningApps,
    soundbar,
    syncKnownDevices,
    startDiscoveryScan,
    refreshApps,
    refreshSoundbar,
    handleConnect,
    handleStopAll,
    handleModeChange,
    handleAppChipsChange,
    handleAddCustomApp,
    handleApplyLatency,
    handleSaveAudioOptions,
    handleSoundbarCmd,
    handleFallbackVolume,
    handleLocalOutput,
    handleSyncDelay,
  };
}
