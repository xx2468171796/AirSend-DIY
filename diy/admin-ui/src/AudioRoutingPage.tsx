// 本页用 T08 设置 / 表单页（PAGE-TEMPLATES.md §T08）
import { useEffect, useMemo, useState } from "react";
import { AppWindow, AudioLines, Gauge, Plus, RefreshCw } from "lucide-react";
import {
  Button,
  Choice,
  ChoiceTiles,
  FormField,
  FormSection,
  PageHeader,
  Panel,
  SideNavLayout,
  Slider,
  Switch,
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import { AudioAppsPanel } from "./AudioAppsPanel";
import type {
  AudioEndpoint,
  AudioOptions,
  DiyRoutingConfig,
  LatencyPreset,
  RoutingMode,
  RunningAudioApp,
} from "./types";

export interface AudioRoutingPageProps {
  routing: DiyRoutingConfig;
  runningApps: RunningAudioApp[];
  presets: LatencyPreset[];
  audioEndpoints: AudioEndpoint[];
  audioOptions: AudioOptions;
  latencyMs: number;
  localBuffer: boolean;
  actionBusy: boolean;
  onSaveRouting: (next: DiyRoutingConfig) => Promise<void>;
  onRefreshApps: () => Promise<void>;
  onSaveAudioOptions: (next: AudioOptions) => Promise<void>;
  onRefreshEndpoints: () => Promise<void>;
  onApplyLatency: (ms: number) => Promise<void>;
  onSaveLocalBuffer: (enabled: boolean) => Promise<void>;
}

export function AudioRoutingPage(props: AudioRoutingPageProps) {
  const notify = useNotify();
  const [latencyDraft, setLatencyDraft] = useState(props.latencyMs);
  const [latencyBusy, setLatencyBusy] = useState(false);
  const [addExeOpen, setAddExeOpen] = useState(false);

  useEffect(() => {
    setLatencyDraft(props.latencyMs);
  }, [props.latencyMs]);

  const applyLatencyNow = async (ms: number) => {
    const clamped = Math.max(30, Math.min(3000, Math.round(ms / 10) * 10));
    setLatencyDraft(clamped);
    if (clamped === props.latencyMs) return;
    setLatencyBusy(true);
    try {
      await props.onApplyLatency(clamped);
      notify(`无线推流目标延迟已更新为 ${clamped} ms`);
    } catch (err) {
      notify(errorText(err, "更新延迟失败"), "error");
    } finally {
      setLatencyBusy(false);
    }
  };

  const endpointOptions = useMemo(() => {
    const base = [
      { value: "__default__", label: "跟随 Windows 系统当前默认输出设备（推荐）" },
      ...props.audioEndpoints.map((ep) => ({
        value: ep.id,
        label: `${ep.name}${ep.is_default ? "（当前系统默认）" : ""}`,
      })),
    ];
    if (
      props.audioOptions.device_id &&
      !props.audioEndpoints.some((ep) => ep.id === props.audioOptions.device_id)
    ) {
      base.push({
        value: props.audioOptions.device_id,
        label: `上次记住的音频端点 (${props.audioOptions.device_id.slice(0, 18)}…)`,
      });
    }
    return base;
  }, [props.audioEndpoints, props.audioOptions.device_id]);

  const activePresetValue = useMemo(() => {
    const hit = props.presets.find((p) => p.latency_ms === props.latencyMs);
    return hit ? String(hit.latency_ms) : "80";
  }, [props.presets, props.latencyMs]);

  return (
    <>
      <PageHeader
        title="音源路由与超低延迟"
        description="基于 Windows 10/11 WASAPI Process Loopback 实现应用级无损抓音混音，切换音源模式时保持 AirPlay 2 会话不断连；局域网缓冲支持低至 30–80 ms 的超低延迟输出。"
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void Promise.all([props.onRefreshApps(), props.onRefreshEndpoints()]).then(
                  () => notify("已刷新当前发声软件与 Windows 音频输出端点"),
                  (err) => notify(errorText(err, "刷新音频进程失败"), "error"),
                );
              }}
            >
              <RefreshCw />
              刷新音频进程与端点
            </Button>
            <Button size="sm" onClick={() => setAddExeOpen(true)}>
              <Plus />
              添加自定义进程 (.exe)
            </Button>
          </>
        }
      />

      <SideNavLayout
        label="音源与延迟分节"
        sections={[
          {
            id: "mode",
            label: "捕获模式与声卡端点",
            icon: <AudioLines />,
            content: (
              <Panel
                title="音源捕获模式与本机输出控制"
                description="切换下方任一捕获模式均通过 HotSwitchCapture 内存热切换生效，无需断开 TCL Q95K 连接。"
              >
                <FormSection>
                  <FormField label="WASAPI 音源分流模式" htmlFor="routing-mode-tiles" full>
                    <ChoiceTiles
                      id="routing-mode-tiles"
                      label="WASAPI 音源分流模式"
                      columns={3}
                      value={props.routing.mode}
                      onValueChange={(mode) =>
                        void props.onSaveRouting({ ...props.routing, mode: mode as RoutingMode })
                      }
                      options={[
                        {
                          value: "system_all",
                          label: "整机全部声音",
                          hint: "捕获选定声卡端点的全部系统声音（音乐、浏览器、播放器、游戏全部无线输出）",
                        },
                        {
                          value: "selected_apps",
                          label: `仅已选软件混音（已选 ${props.routing.selected_apps.length} 个）`,
                          hint: "只抓取名单内软件（如 QQ 音乐）实时混音推送到回音壁，电脑其他声音互不干扰",
                        },
                        {
                          value: "exclude_apps",
                          label: `整机排除打扰软件（排除 ${props.routing.excluded_apps.length} 个）`,
                          hint: "推送电脑整机声音，但精准剔除微信、企业微信或系统通知提示音",
                        },
                      ]}
                    />
                  </FormField>
                  <FormField
                    label="Windows 环回捕获声卡端点"
                    htmlFor="wasapi-endpoint-choice"
                    hint="整机模式下抓取该输出设备的混音流；建议选「跟随系统默认」，避免切换耳机/声卡后抓空静音"
                  >
                    <Choice
                      label="Windows 环回捕获声卡端点"
                      value={props.audioOptions.device_id ?? "__default__"}
                      onChange={(val) =>
                        void props.onSaveAudioOptions({
                          ...props.audioOptions,
                          device_id: val === "__default__" ? null : val,
                        })
                      }
                      options={endpointOptions}
                    />
                  </FormField>
                  <FormField
                    label="无线投音时自动将电脑本机静音"
                    htmlFor="mute-local-switch"
                    hint="开启后声音只从回音壁发出；若希望电脑耳机/音箱同时出声，请关闭此开关"
                  >
                    <Switch
                      id="mute-local-switch"
                      checked={props.audioOptions.mute_local}
                      onCheckedChange={(mute_local) =>
                        void props.onSaveAudioOptions({ ...props.audioOptions, mute_local })
                      }
                    />
                  </FormField>
                </FormSection>
              </Panel>
            ),
          },
          {
            id: "apps",
            label: "应用进程分流名单",
            icon: <AppWindow />,
            content: (
              <AudioAppsPanel
                routing={props.routing}
                runningApps={props.runningApps}
                addOpen={addExeOpen}
                onOpenAdd={() => setAddExeOpen(true)}
                onCloseAdd={() => setAddExeOpen(false)}
                onSaveRouting={props.onSaveRouting}
              />
            ),
          },
          {
            id: "latency",
            label: "超低延迟与时钟调优",
            icon: <Gauge />,
            content: (
              <Panel
                title="局域网超低延迟缓冲与 gPTP 时钟"
                description="苹果手机原生 AirPlay 固定缓冲约 2000 ms；本机无遮挡近距离 Wi-Fi 下推荐 50–80 ms，切歌与拉进度条几乎零延迟。"
                actions={
                  <Button
                    size="sm"
                    disabled={latencyBusy || props.actionBusy || latencyDraft === props.latencyMs}
                    disabledReason={
                      latencyDraft === props.latencyMs
                        ? "当前滑块值已生效，拖动修改后可点击应用"
                        : undefined
                    }
                    onClick={() => void applyLatencyNow(latencyDraft)}
                  >
                    立即应用 {latencyDraft} ms
                  </Button>
                }
              >
                <FormSection>
                  <FormField label="局域网环境延迟档位预设" htmlFor="latency-preset-tiles" full>
                    <ChoiceTiles
                      id="latency-preset-tiles"
                      label="局域网环境延迟档位预设"
                      columns={4}
                      value={activePresetValue}
                      onValueChange={(msStr) => void applyLatencyNow(Number(msStr))}
                      options={props.presets.map((p) => ({
                        value: String(p.latency_ms),
                        label: p.label,
                        hint: p.description,
                      }))}
                    />
                  </FormField>
                  <FormField
                    label="精细目标缓冲延迟 (30–500 ms 快捷段)"
                    htmlFor="custom-latency-slider"
                    hint={`当前已生效：${props.latencyMs} ms（步进 10 ms，零冷却等待，松手或点击右上按钮立即重协商）`}
                    full
                  >
                    <Slider
                      id="custom-latency-slider"
                      label="精细目标缓冲延迟"
                      min={30}
                      max={500}
                      step={10}
                      unit=" ms"
                      withInput
                      disabled={latencyBusy || props.actionBusy}
                      value={latencyDraft}
                      onChange={setLatencyDraft}
                      onCommit={(val) => void applyLatencyNow(val)}
                    />
                  </FormField>
                  <FormField
                    label="超低延迟本地发送微缓冲 (24 ms UltraLow)"
                    htmlFor="ultra-buffer-switch"
                    hint="将本地 ALAC 编码预热队列压缩至 3 帧（约 24 ms）并启用 Windows 1ms 高精度定时器"
                  >
                    <Switch
                      id="ultra-buffer-switch"
                      checked={props.localBuffer}
                      onCheckedChange={(enabled) => void props.onSaveLocalBuffer(enabled)}
                    />
                  </FormField>
                  <FormField
                    label="强制回退旧版 NTP 软件时钟"
                    htmlFor="legacy-timing-switch"
                    hint="默认关闭以启用 TCL Q95K 原生 IEEE 1588 gPTP 硬件时钟同步（仅在路由器拦截 UDP 319/320 时开启）"
                  >
                    <Switch
                      id="legacy-timing-switch"
                      checked={props.audioOptions.legacy_timing}
                      onCheckedChange={(legacy_timing) =>
                        void props.onSaveAudioOptions({ ...props.audioOptions, legacy_timing })
                      }
                    />
                  </FormField>
                </FormSection>
              </Panel>
            ),
          },
        ]}
      />
    </>
  );
}
