// 本页用 T03 指标 + 列表页（PAGE-TEMPLATES.md §T03）
import { useMemo, useState } from "react";
import {
  AudioLines,
  Clock,
  Layers,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Speaker,
  TriangleAlert,
  Volume2,
} from "lucide-react";
import {
  Button,
  CellText,
  Choice,
  CopyableValue,
  DataTable,
  FormField,
  FormSection,
  LiveStatus,
  MetricCard,
  MetricGrid,
  PageBody,
  PageHeader,
  Panel,
  QueryBar,
  ResourcePanel,
  RowActionBar,
  SegmentedControl,
  Slider,
  StatusBadge,
  Switch,
  TodoInbox,
  errorText,
  useLocalPagination,
  useNotify,
  type Column,
  type Freshness,
} from "@ankotti/admin-ui";
import { GroupStreamDialog, ManualDeviceDialog } from "./SpeakerDialogs";
import {
  primaryIpOf,
  type Device,
  type DeviceKind,
  type RoutingMode,
  type SoundbarStatus,
  type StreamingInfo,
} from "./types";

const KIND_LABELS: Record<DeviceKind, string> = {
  homepod: "Apple HomePod",
  appletv: "Apple TV",
  airportexpress: "AirPort Express",
  otherairplay: "AirPlay 2 回音壁 / 音箱",
};

const ROUTING_LABELS: Record<RoutingMode, string> = {
  system_all: "整机全部声音",
  selected_apps: "仅已选软件混音",
  exclude_apps: "排除打扰软件",
};

export interface SpeakersPageProps {
  devices: Device[];
  activeStreams: StreamingInfo[];
  busyDeviceId: string | null;
  actionBusy: boolean;
  volumePct: number;
  latencyMs: number;
  legacyTiming: boolean;
  multiDevice: boolean;
  autoReconnect: boolean;
  routingMode: RoutingMode;
  soundbar: SoundbarStatus | undefined;
  liveState: Freshness;
  liveTime: number | null;
  streamError: string | null;
  onClearError: () => void;
  onRescan: () => Promise<void>;
  onConnect: (device: Device) => Promise<void>;
  onDisconnect: (device: Device) => Promise<void>;
  onStopAll: () => Promise<void>;
  onVolumePreview: (pct: number) => void;
  onVolumeCommit: (pct: number) => Promise<void>;
  onMultiDeviceChange: (enabled: boolean) => Promise<void>;
  onAutoReconnectChange: (enabled: boolean) => Promise<void>;
  onQuickRoutingChange: (mode: RoutingMode) => Promise<void>;
  onAddManualDevice: (ip: string, port: number | null, name: string | null) => Promise<void>;
  onStartGroup: (firstId: string, secondId: string) => Promise<void>;
  onNavigate: (tabId: string) => void;
}

export function SpeakersPage(props: SpeakersPageProps) {
  const notify = useNotify();
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [protocolFilter, setProtocolFilter] = useState("all");
  const [manualOpen, setManualOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);

  const streaming = props.activeStreams.length > 0;
  const primaryStream = props.activeStreams[0];

  const isDeviceStreaming = (device: Device): boolean => {
    const ip = primaryIpOf(device);
    return props.activeStreams.some((s) => s.ip === ip && s.port === device.port);
  };

  const filteredDevices = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return props.devices.filter((d) => {
      const ip = primaryIpOf(d);
      const hitKw =
        !kw ||
        d.name.toLowerCase().includes(kw) ||
        ip.toLowerCase().includes(kw) ||
        (d.model ?? "").toLowerCase().includes(kw);
      const hitProto =
        protocolFilter === "all" ||
        (protocolFilter === "ap2" && d.supports_airplay2) ||
        (protocolFilter === "active" && isDeviceStreaming(d));
      return hitKw && hitProto;
    });
  }, [props.devices, props.activeStreams, search, protocolFilter]);

  const paged = useLocalPagination(filteredDevices, { pageSize: 8 });

  const columns: Column<Device>[] = [
    {
      key: "name",
      title: "音箱 / 回音壁",
      maxWidth: 300,
      render: (d) => (
        <CellText
          primary={<strong>{d.name}</strong>}
          secondary={d.model ?? KIND_LABELS[d.kind]}
          secondaryTitle={d.model ?? KIND_LABELS[d.kind]}
        />
      ),
    },
    {
      key: "status",
      title: "推流状态",
      width: 132,
      render: (d) => {
        if (props.busyDeviceId === d.id) return <StatusBadge tone="info">正在握手</StatusBadge>;
        if (isDeviceStreaming(d)) return <StatusBadge tone="success">正在无损推流</StatusBadge>;
        if (d.available === false) return <StatusBadge tone="danger">离线不可达</StatusBadge>;
        return <StatusBadge tone="neutral">待命就绪</StatusBadge>;
      },
    },
    {
      key: "address",
      title: "局域网地址",
      width: 190,
      render: (d) => <CopyableValue variant="inline" value={`${primaryIpOf(d)}:${d.port}`} label={`${d.name} 的地址`} />,
    },
    {
      key: "protocol",
      title: "时钟与协议",
      width: 210,
      render: (d) => (
        <CellText
          primary={d.supports_airplay2 ? "AirPlay 2 · ALAC 无损" : "RAOP · 一代兼容"}
          secondary={
            d.supports_airplay2 && !props.legacyTiming
              ? `IEEE 1588 gPTP 硬件时钟 · ${props.latencyMs} ms`
              : `NTP 软件时钟 · ${props.latencyMs} ms`
          }
        />
      ),
    },
    {
      key: "actions",
      title: "操作",
      kind: "actions",
      width: 260,
      render: (d) => {
        const active = isDeviceStreaming(d);
        return (
          <RowActionBar
            label={`${d.name}的操作`}
            actions={[
              active
                ? {
                    key: "stop",
                    label: "断开推流",
                    icon: <Pause />,
                    disabled: props.actionBusy,
                    onSelect: () => void props.onDisconnect(d),
                  }
                : {
                    key: "play",
                    label: props.multiDevice && streaming ? "加入同步推流" : "开始推流",
                    icon: <Play />,
                    disabled: props.actionBusy || d.available === false,
                    disabledReason: d.available === false ? "该音箱当前离线不可达" : undefined,
                    onSelect: () => void props.onConnect(d),
                  },
              {
                key: "soundbar",
                label: "硬件直控",
                icon: <SlidersHorizontal />,
                onSelect: () => props.onNavigate("soundbar"),
              },
              {
                key: "routing",
                label: "音源与延迟",
                icon: <AudioLines />,
                onSelect: () => props.onNavigate("routing"),
              },
            ]}
          />
        );
      },
    },
  ];

  const groupOptions = props.devices
    .filter((d) => d.supports_airplay2 && d.available !== false)
    .map((d) => ({ value: d.id, label: `${d.name} (${primaryIpOf(d)})` }));

  const sbSummary = props.soundbar?.reachable
    ? `回音壁物理音量 ${props.soundbar.volume} / ${props.soundbar.max_volume}${props.soundbar.muted ? "（已静音）" : ""}`
    : "可在「回音壁硬件直控」调节功放音量与低音";

  return (
    <>
      <PageHeader
        title="无线音箱与推流"
        description="自动通过 mDNS 发现局域网内的 TCL Q95K 回音壁与 AirPlay 2 音箱，采用 IEEE 1588 gPTP 硬件时钟与 44.1kHz/16-bit ALAC 实时无损直推。"
        actions={
          <>
            <LiveStatus state={props.liveState} dataTime={props.liveTime} />
            {streaming && (
              <Button size="sm" variant="destructive-outline" disabled={props.actionBusy} onClick={() => void props.onStopAll()}>
                <Pause />停止全部推流
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={props.actionBusy}
              onClick={() => {
                void props.onRescan().then(
                  () => notify("已重新扫描局域网 AirPlay 2 音箱"),
                  (err) => notify(errorText(err, "重新扫描失败"), "error"),
                );
              }}
            >
              <RefreshCw />重新扫描
            </Button>
            <Button size="sm" onClick={() => setManualOpen(true)}>
              <Plus />手动添加回音壁
            </Button>
          </>
        }
      />
      <PageBody>
        <MetricGrid>
          <MetricCard
            title="当前无线输出"
            icon={Speaker}
            value={streaming ? (props.activeStreams.length > 1 ? `${props.activeStreams.length} 台同步` : (primaryStream?.name ?? "已连接")) : "未推流"}
            note={streaming && primaryStream ? `${primaryStream.ip}:${primaryStream.port} · 无损实时传输中` : `已发现 ${props.devices.length} 台局域网设备`}
          />
          <MetricCard
            title="端到端缓冲延迟"
            icon={Clock}
            value={props.latencyMs}
            unit="ms"
            note={props.legacyTiming ? "NTP 兼容时钟 · 零冷却即时调优" : "IEEE 1588 gPTP 硬件时钟同步"}
          />
          <MetricCard title="软件推流音量" icon={Volume2} value={props.volumePct} unit="%" note={sbSummary} />
          <MetricCard title="当前音源分流" icon={Radio} value={ROUTING_LABELS[props.routingMode]} note="支持播放途中零断连实时热切换" />
        </MetricGrid>

        {props.streamError && (
          <TodoInbox
            title="需要留意的链路异常"
            items={[
              {
                key: "stream-err",
                icon: <TriangleAlert />,
                tone: "danger",
                title: "最近一次无线推流返回异常",
                detail: props.streamError,
                meta: "刚刚",
                actions: [
                  {
                    key: "retry",
                    label: "重新扫描并清除",
                    primary: true,
                    onSelect: () => {
                      props.onClearError();
                      void props.onRescan();
                    },
                  },
                  {
                    key: "diag",
                    label: "查看运行诊断",
                    onSelect: () => props.onNavigate("diagnostics"),
                  },
                ],
              },
            ]}
          />
        )}

        <Panel
          title="实时推流控制与音源热切换"
          description="推流音量调节的是电脑发往 AirPlay 通道的音频增益；TCL Q95K 功放本体的物理音量与低音可在「回音壁硬件直控」页面直接控制。"
          actions={
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={groupOptions.length < 2 || streaming || props.actionBusy}
                disabledReason={
                  streaming
                    ? "请先停止当前推流后再组建双音箱同步组群"
                    : groupOptions.length < 2
                      ? "局域网内需至少发现 2 台 AirPlay 2 音箱才可组建同步组群"
                      : undefined
                }
                onClick={() => setGroupOpen(true)}
              >
                <Layers />
                双音箱同步组群
              </Button>
              <Button size="sm" variant="outline" onClick={() => props.onNavigate("soundbar")}>
                <SlidersHorizontal />
                TCL Q95K 硬件直控
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField
              label="AirPlay 软件推流音量"
              htmlFor="stream-volume-slider"
              hint="拖动即时下发 RTSP SET_PARAMETER 音量，松手自动记忆当前回音壁偏好"
            >
              <Slider
                id="stream-volume-slider"
                label="AirPlay 软件推流音量"
                min={0}
                max={100}
                step={1}
                unit="%"
                withInput
                value={props.volumePct}
                onChange={props.onVolumePreview}
                onCommit={(val) => void props.onVolumeCommit(val)}
              />
            </FormField>
            <FormField
              label="音源实时热切换（不断连）"
              htmlFor="quick-routing-mode"
              hint="切到「仅已选软件」可只投 QQ 音乐，切到「排除打扰」可屏蔽微信提示音"
            >
              <SegmentedControl
                label="音源实时热切换"
                value={props.routingMode}
                onValueChange={(mode) => void props.onQuickRoutingChange(mode)}
                options={[
                  { value: "system_all", label: "整机全部声音" },
                  { value: "selected_apps", label: "仅已选软件" },
                  { value: "exclude_apps", label: "排除打扰软件" },
                ]}
              />
            </FormField>
            <FormField
              label="允许同时推流到多台音箱"
              htmlFor="multi-device-switch"
              hint="开启后可在播放途中继续点击其他音箱加入多房间同步播放"
            >
              <Switch
                id="multi-device-switch"
                checked={props.multiDevice}
                disabled={props.actionBusy}
                onCheckedChange={(next) => void props.onMultiDeviceChange(next)}
              />
            </FormField>
            <FormField
              label="网络波动自动重连回音壁"
              htmlFor="auto-reconnect-switch"
              hint="Wi-Fi 瞬断或回音壁待机唤醒后自动恢复推流（最多重试 3 次）"
            >
              <Switch
                id="auto-reconnect-switch"
                checked={props.autoReconnect}
                onCheckedChange={(next) => void props.onAutoReconnectChange(next)}
              />
            </FormField>
          </FormSection>
        </Panel>

        <ResourcePanel
          title="局域网音箱与回音壁"
          count={filteredDevices.length}
          unit="台"
          description="跨网段或路由器开启了 AP 隔离 / 禁组播时，可点击右上角「手动添加回音壁」直接按 IP（如 192.168.5.109）连接。"
          filters={
            <QueryBar
              value={searchDraft}
              onChange={(v) => {
                setSearchDraft(v);
                setSearch(v);
                paged.setPage(1);
              }}
              onSearch={() => {
                setSearch(searchDraft);
                paged.setPage(1);
              }}
              onReset={() => {
                setSearchDraft("");
                setSearch("");
                setProtocolFilter("all");
                paged.setPage(1);
              }}
              placeholder="搜索回音壁名称、型号或 IP 地址"
            >
              <Choice
                label="筛选状态"
                value={protocolFilter}
                onChange={(v) => {
                  setProtocolFilter(v);
                  paged.setPage(1);
                }}
                options={[
                  { value: "all", label: "范围：全部设备" },
                  { value: "ap2", label: "仅 AirPlay 2 设备" },
                  { value: "active", label: "正在推流中" },
                ]}
              />
            </QueryBar>
          }
        >
          <DataTable
            caption="局域网音箱与回音壁列表"
            rows={paged.pageRows}
            rowKey={(d) => d.id}
            columns={columns}
            rowHeight="medium"
            pagination={paged.pagination}
            emptyKind={search || protocolFilter !== "all" ? "no-results" : "empty"}
            emptyAction={
              search || protocolFilter !== "all" ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearchDraft("");
                    setSearch("");
                    setProtocolFilter("all");
                  }}
                >
                  清空筛选条件
                </Button>
              ) : (
                <Button onClick={() => setManualOpen(true)}>按 IP 手动添加回音壁</Button>
              )
            }
          />
        </ResourcePanel>
      </PageBody>

      <ManualDeviceDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        onAdd={props.onAddManualDevice}
      />
      <GroupStreamDialog
        open={groupOpen}
        options={groupOptions}
        onClose={() => setGroupOpen(false)}
        onStart={props.onStartGroup}
      />
    </>
  );
}
