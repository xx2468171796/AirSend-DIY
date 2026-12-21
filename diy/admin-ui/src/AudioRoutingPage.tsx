// 本页用 T08 设置 / 表单页（PAGE-TEMPLATES.md §T08）
import { useEffect, useMemo, useState } from "react";
import { AppWindow, AudioLines, Gauge, Plus, RefreshCw, Wifi } from "lucide-react";
import {
  Button,
  Choice,
  ChoiceTiles,
  FormField,
  FormSection,
  PageHeader,
  Panel,
  SegmentedControl,
  SideNavLayout,
  Slider,
  Switch,
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import { AudioAppsPanel } from "./AudioAppsPanel";
import { StreamQualityPanel } from "./StreamQualityPanel";
import type {
  AppTarget,
  AudioEndpoint,
  AudioOptions,
  DiyRoutingConfig,
  LatencyPreset,
  LocalOutput,
  RoutingMode,
  RunningAudioApp,
  StreamQualityMode,
  StreamQualityPresetInfo,
} from "./types";

export interface AudioRoutingPageProps {
  routing: DiyRoutingConfig;
  runningApps: RunningAudioApp[];
  presets: LatencyPreset[];
  qualityPresets: StreamQualityPresetInfo[];
  audioEndpoints: AudioEndpoint[];
  audioOptions: AudioOptions;
  latencyMs: number;
  localBuffer: boolean;
  actionBusy: boolean;
  onSaveRouting: (next: DiyRoutingConfig) => Promise<void>;
  onLocalOutputChange: (output: LocalOutput) => Promise<void>;
  onSoloSingleApp: (app: AppTarget) => Promise<void>;
  onRefreshApps: () => Promise<void>;
  onSaveAudioOptions: (next: AudioOptions) => Promise<void>;
  onRefreshEndpoints: () => Promise<void>;
  onApplyLatency: (ms: number) => Promise<void>;
  onSelectQuality: (q: StreamQualityMode) => Promise<void>;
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
    const clamped = Math.max(250, Math.min(2000, Math.round(ms / 10) * 10));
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

  const selectedEndpointValue =
    props.routing.system_device_id ?? props.audioOptions.device_id ?? "__default__";

  const endpointOptions = useMemo(() => {
    const base = [
      { value: "__default__", label: "跟随 Windows 系统默认输出设备" },
      ...props.audioEndpoints.map((ep) => ({
        value: ep.id,
        label: `${ep.name}${ep.is_default ? "（当前系统默认）" : ""}`,
      })),
    ];
    if (
      selectedEndpointValue !== "__default__" &&
      !props.audioEndpoints.some((ep) => ep.id === selectedEndpointValue)
    ) {
      base.push({
        value: selectedEndpointValue,
        label: `已绑定硬件端点 (${selectedEndpointValue.slice(0, 18)}…)`,
      });
    }
    return base;
  }, [props.audioEndpoints, selectedEndpointValue]);

  const activePresetValue = useMemo(() => {
    const hit = props.presets.find((p) => p.latency_ms === props.latencyMs);
    return hit ? String(hit.latency_ms) : "320";
  }, [props.presets, props.latencyMs]);

  return (
    <>
      <PageHeader
        title="音源路由与单独软件播放"
        description="基于 Windows 10/11 WASAPI Process Loopback 无损抓取单个或多个指定软件（如单独只播 QQ 音乐），支持电脑与回音壁同时发声并在播放途中零断连热切换。"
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
              刷新发声软件列表
            </Button>
            <Button size="sm" onClick={() => setAddExeOpen(true)}>
              <Plus />
              手动添加软件 (.exe)
            </Button>
          </>
        }
      />

      <SideNavLayout
        label="音源路由与延迟分节"
        sections={[
          {
            id: "apps",
            label: "选择单独播放的软件",
            icon: <AppWindow />,
            content: (
              <AudioAppsPanel
                routing={props.routing}
                runningApps={props.runningApps}
                addOpen={addExeOpen}
                onOpenAdd={() => setAddExeOpen(true)}
                onCloseAdd={() => setAddExeOpen(false)}
                onSaveRouting={props.onSaveRouting}
                onSoloSingleApp={props.onSoloSingleApp}
              />
            ),
          },
          {
            id: "mode",
            label: "捕获模式与双端同播",
            icon: <AudioLines />,
            content: (
              <Panel
                title="WASAPI 音源分流模式与双端同播控制"
                description="所有模式在推流过程中均可直接点击无感切换，绝不会报错或断开回音壁连接。"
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
                          hint: "捕获选定声卡端点的全部电脑声音（音乐、视频、浏览器、游戏全部输出）",
                        },
                        {
                          value: "selected_apps",
                          label: `只播已选软件（已选 ${props.routing.selected_apps.length} 个）`,
                          hint: "单独只抓取名单内软件（如 QQ 音乐）输出到回音壁，不抓取其他软件声音",
                        },
                        {
                          value: "exclude_apps",
                          label: `排除打扰软件（已排除 ${props.routing.excluded_apps.length} 个）`,
                          hint: "输出整机声音，但精准剔除微信、企业微信或钉钉消息提示音",
                        },
                      ]}
                    />
                  </FormField>

                  <FormField
                    label="双端同时播放开关"
                    htmlFor="routing-dual-output"
                    hint="决定推流期间电脑本机音箱/耳机是与回音壁同时发声，还是自动静音只让回音壁响"
                    full
                  >
                    <SegmentedControl
                      label="双端同时播放开关"
                      value={props.routing.local_output}
                      onValueChange={(v) => void props.onLocalOutputChange(v)}
                      options={[
                        { value: "sync", label: "电脑 + 回音壁 同时播放" },
                        { value: "soundbar_only", label: "只让回音壁响（电脑静音）" },
                      ]}
                    />
                  </FormField>

                  <FormField
                    label="Windows 环回捕获声卡端点"
                    htmlFor="wasapi-endpoint-choice"
                    hint="整机模式下抓取并控制该物理声卡端点（装有 FxSound 时推荐绑定实际物理声卡/耳机端点）"
                    full
                  >
                    <Choice
                      label="Windows 环回捕获声卡端点"
                      value={selectedEndpointValue}
                      onChange={(val) =>
                        void props.onSaveAudioOptions({
                          ...props.audioOptions,
                          device_id: val === "__default__" ? null : val,
                        })
                      }
                      options={endpointOptions}
                    />
                  </FormField>
                </FormSection>
              </Panel>
            ),
          },
          {
            id: "quality",
            label: "无线推送音质与弱网抗抖",
            icon: <Wifi />,
            content: (
              <StreamQualityPanel
                quality={props.routing.stream_quality ?? "lossless"}
                presets={props.qualityPresets}
                latencyMs={props.latencyMs}
                onSelectQuality={props.onSelectQuality}
                onApplyRecommendedLatency={applyLatencyNow}
              />
            ),
          },
          {
            id: "latency",
            label: "低延迟缓冲调优",
            icon: <Gauge />,
            content: (
              <Panel
                title="TCL Q95K 9.1.4 专属无线缓冲调优"
                description="TCL Q95K 机身无线低音炮与后环绕硬件底噪窗口约 220 ms；推荐 250–320 ms 兼顾切歌低延迟与全天候零断音。"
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
                  <FormField label="TCL Q95K 校准延迟档位 (250–2000 ms)" htmlFor="latency-preset-tiles" full>
                    <ChoiceTiles
                      id="latency-preset-tiles"
                      label="TCL Q95K 校准延迟档位"
                      columns={3}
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
                    label="精细目标缓冲延迟 (250–2000 ms)"
                    htmlFor="custom-latency-slider"
                    hint={`当前已生效：${props.latencyMs} ms（内部自动预留 +1000 ms / 最高 3000 ms 防溢出环形缓冲余量，彻底杜绝暂停重播）`}
                    full
                  >
                    <Slider
                      id="custom-latency-slider"
                      label="精细目标缓冲延迟"
                      min={250}
                      max={2000}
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
                    hint="将电脑本地 ALAC 编码队列压缩至 3 帧（约 24 ms）并启用 Windows 1ms 高精度多媒体定时器"
                  >
                    <Switch
                      id="ultra-buffer-switch"
                      checked={props.localBuffer}
                      onCheckedChange={(enabled) => void props.onSaveLocalBuffer(enabled)}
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
