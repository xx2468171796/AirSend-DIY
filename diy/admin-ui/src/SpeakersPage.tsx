// 本页用 T03 指标 + 列表页（PAGE-TEMPLATES.md §T03）
import { useMemo, useState } from "react";
import {
  AudioLines, Layers, Laptop, Pause, Play, Plus, Radio, RefreshCw,
  SlidersHorizontal, Speaker, TriangleAlert, Volume2,
} from "lucide-react";
import {
  Button, CellText, Choice, CopyableValue, DataTable, LiveStatus, MetricCard,
  MetricGrid, PageBody, PageHeader, QueryBar, ResourcePanel, RowActionBar,
  StatusBadge, TodoInbox, errorText, useLocalPagination, useNotify,
  type Column, type Freshness,
} from "@ankotti/admin-ui";
import { DualVolumeMasterPanel } from "./DualVolumeMasterPanel";
import { GroupStreamDialog, ManualDeviceDialog } from "./SpeakerDialogs";
import {
  primaryIpOf, type CalibrationReport, type Device, type DeviceKind, type DiyRoutingConfig,
  type LocalOutput, type PcAudioState, type RoutingMode,
  type SoundbarStatus, type StreamQualityMode, type StreamQualityPresetInfo,
  type StreamingInfo, type TuningPresetInfo,
} from "./types";

const KIND_LABELS: Record<DeviceKind, string> = {
  homepod: "Apple HomePod",
  appletv: "Apple TV",
  airportexpress: "AirPort Express",
  otherairplay: "AirPlay 2 回音壁 / 音箱",
};

const ROUTING_LABELS: Record<RoutingMode, string> = {
  system_all: "整机全部声音",
  selected_apps: "仅播已选软件",
  exclude_apps: "排除打扰软件",
};

export interface SpeakersPageProps {
  devices: Device[];
  activeStreams: StreamingInfo[];
  busyDeviceId: string | null;
  actionBusy: boolean;
  volumePct: number;
  allowFullVolume: boolean;
  pcAudio: PcAudioState;
  localOutput: LocalOutput;
  latencyMs: number;
  multiDevice: boolean;
  autoReconnect: boolean;
  routing: DiyRoutingConfig;
  tuningPresets: TuningPresetInfo[];
  qualityPresets: StreamQualityPresetInfo[];
  soundbar: SoundbarStatus | undefined;
  calibrating: boolean;
  metronomeActive: boolean;
  lastCalibration: CalibrationReport | null;
  liveState: Freshness;
  liveTime: number | null;
  streamError: string | null;
  onClearError: () => void;
  onRescan: () => Promise<void>;
  onConnect: (device: Device) => Promise<void>;
  onDisconnect: (device: Device) => Promise<void>;
  onStopAll: () => Promise<void>;
  onVolumeDrag: (pct: number) => void;
  onVolumeCommit: (pct: number) => Promise<void>;
  onSoundbarMuteChange: (muted: boolean) => Promise<void>;
  onPcVolumeDrag: (pct: number) => void;
  onPcVolumeCommit: (pct: number) => Promise<void>;
  onPcMuteChange: (muted: boolean) => Promise<void>;
  onLocalOutputChange: (output: LocalOutput) => Promise<void>;
  onSyncDelayDrag: (ms: number) => void;
  onSyncDelayCommit: (ms: number) => Promise<void>;
  onAutoCalibrate: () => Promise<void>;
  onToggleMetronome: (enabled: boolean) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
  onSelectQuality: (q: StreamQualityMode) => Promise<void>;
  onQuickRoutingChange: (mode: RoutingMode, ensureExe?: string) => Promise<void>;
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
  const volMax = props.allowFullVolume ? 100 : 60;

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

  const handleOutputSwitch = async (val: string) => {
    if (val === "pc_only") {
      if (streaming) await props.onStopAll();
      else await props.onPcMuteChange(false);
      return;
    }
    const desired: LocalOutput = val === "both" ? "sync" : "soundbar_only";
    await props.onLocalOutputChange(desired);
    if (!streaming) {
      const preferred =
        props.devices.find((d) => props.soundbar?.ip && primaryIpOf(d) === props.soundbar.ip) ??
        props.devices.find((d) => d.supports_airplay2 && d.port === 7000 && d.available !== false) ??
        props.devices.find((d) => d.supports_airplay2 && d.available !== false) ??
        props.devices[0];
      if (preferred) await props.onConnect(preferred);
    }
  };

  const activePresetLabel =
    props.tuningPresets.find((p) => p.id === props.routing.software_eq.preset)?.label ??
    "自定义 5 段 EQ";
  const selectedAppsSummary =
    props.routing.selected_apps.map((a) => a.display_name).join("、") || "QQ 音乐";

  const columns: Column<Device>[] = [
    {
      key: "name",
      title: "音箱 / 回音壁",
      maxWidth: 280,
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
      width: 185,
      render: (d) => (
        <CopyableValue variant="inline" value={`${primaryIpOf(d)}:${d.port}`} label={`${d.name} 的地址`} />
      ),
    },
    {
      key: "protocol",
      title: "链路与同步状态",
      width: 230,
      render: (d) => (
        <CellText
          primary={d.supports_airplay2 ? "AirPlay 2 · 44.1kHz ALAC 无损" : "RAOP · 一代兼容"}
          secondary={
            props.localOutput === "sync"
              ? `双端同步 (+${props.routing.sync_delay_ms}ms) · 缓冲 ${props.latencyMs}ms`
              : `回音壁独播 · 缓冲 ${props.latencyMs}ms`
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
                    label: props.multiDevice && streaming ? "加入同步推流" : "连接并推流",
                    icon: <Play />,
                    disabled: props.actionBusy || d.available === false,
                    disabledReason: d.available === false ? "该音箱当前离线不可达" : undefined,
                    onSelect: () => void props.onConnect(d),
                  },
              {
                key: "soundbar",
                label: "调音与校准",
                icon: <SlidersHorizontal />,
                onSelect: () => props.onNavigate("soundbar"),
              },
              {
                key: "routing",
                label: "选软件与延迟",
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

  return (
    <>
      <PageHeader
        title="无线音箱与推流总控"
        description="支持电脑与 TCL Q95K 回音壁毫秒级对齐同步发声（内置一键麦克风自动声学校准）、单独只播放指定软件、双端音量实时拖动直控与 8 大 64 位母带调音模式。"
        actions={
          <>
            <LiveStatus state={props.liveState} dataTime={props.liveTime} />
            {streaming && (
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={props.actionBusy}
                onClick={() => void props.onStopAll()}
              >
                <Pause />
                停止无线推流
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
              <RefreshCw />
              重新扫描
            </Button>
            <Button size="sm" onClick={() => setManualOpen(true)}>
              <Plus />
              手动添加回音壁
            </Button>
          </>
        }
      />

      <PageBody>
        <MetricGrid>
          <MetricCard
            title="当前出声与同步"
            icon={Speaker}
            value={
              !streaming
                ? "仅电脑本机"
                : props.localOutput === "sync"
                  ? "电脑 + 回音壁同步"
                  : (primaryStream?.name ?? "仅回音壁")
            }
            note={
              streaming && props.localOutput === "sync"
                ? `本机精准延迟 +${props.routing.sync_delay_ms} ms 对齐回音壁`
                : streaming && primaryStream
                  ? `${primaryStream.ip}:${primaryStream.port} · ${props.latencyMs} ms`
                  : `已发现 ${props.devices.length} 台局域网设备`
            }
          />
          <MetricCard
            title="回音壁主音量"
            icon={Volume2}
            value={props.volumePct}
            unit="%"
            note={
              props.soundbar?.muted
                ? "回音壁已静音 · 自动记忆音量"
                : `拖动实时生效 · 记忆保护（上限 ${volMax}%）`
            }
          />
          <MetricCard
            title="电脑本机音量"
            icon={Laptop}
            value={props.pcAudio.volume_pct}
            unit="%"
            note={props.pcAudio.muted ? "本机声卡已静音" : "本机声卡正常发声"}
          />
          <MetricCard
            title="音源与实时调音"
            icon={Radio}
            value={ROUTING_LABELS[props.routing.mode]}
            note={
              props.routing.mode === "selected_apps"
                ? `独播：${selectedAppsSummary} · ${activePresetLabel}`
                : `64位调音：${activePresetLabel}`
            }
          />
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

        <DualVolumeMasterPanel
          streaming={streaming}
          volumePct={props.volumePct}
          volMax={volMax}
          pcAudio={props.pcAudio}
          localOutput={props.localOutput}
          routing={props.routing}
          tuningPresets={props.tuningPresets}
          qualityPresets={props.qualityPresets}
          soundbar={props.soundbar}
          calibrating={props.calibrating}
          metronomeActive={props.metronomeActive}
          lastCalibration={props.lastCalibration}
          onOutputSwitch={handleOutputSwitch}
          onVolumeDrag={props.onVolumeDrag}
          onVolumeCommit={props.onVolumeCommit}
          onSoundbarMuteChange={props.onSoundbarMuteChange}
          onPcVolumeDrag={props.onPcVolumeDrag}
          onPcVolumeCommit={props.onPcVolumeCommit}
          onPcMuteChange={props.onPcMuteChange}
          onSyncDelayDrag={props.onSyncDelayDrag}
          onSyncDelayCommit={props.onSyncDelayCommit}
          onAutoCalibrate={props.onAutoCalibrate}
          onToggleMetronome={props.onToggleMetronome}
          onQuickRoutingChange={props.onQuickRoutingChange}
          onApplyTuningPreset={props.onApplyTuningPreset}
          onSelectQuality={props.onSelectQuality}
          onNavigate={props.onNavigate}
        />

        <ResourcePanel
          title="局域网音箱与回音壁"
          count={filteredDevices.length}
          unit="台"
          description="支持单台直推或多台 AirPlay 2 音箱同步输出；跨网段可点击右上角按 IP 手动添加。"
          actions={
            <Button
              size="sm"
              variant="outline"
              disabled={groupOptions.length < 2 || streaming || props.actionBusy}
              disabledReason={
                streaming
                  ? "请先停止当前推流后再组建双音箱组群"
                  : groupOptions.length < 2
                    ? "需至少发现 2 台 AirPlay 2 音箱"
                    : undefined
              }
              onClick={() => setGroupOpen(true)}
            >
              <Layers />
              双音箱同步组群
            </Button>
          }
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
