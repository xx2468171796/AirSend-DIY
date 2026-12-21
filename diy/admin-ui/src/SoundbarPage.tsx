// 本页用 T08 设置 / 表单页（PAGE-TEMPLATES.md §T08）
import { useEffect, useState } from "react";
import { Activity, Monitor, Power, RefreshCw, SlidersHorizontal, Speaker, Tv, Volume2 } from "lucide-react";
import {
  Button,
  CopyableValue,
  DescriptionList,
  FormField,
  FormSection,
  InlineAlert,
  Input,
  InputGroup,
  LiveStatus,
  PageHeader,
  Panel,
  SegmentedControl,
  SideNavLayout,
  StatusBadge,
  Switch,
  errorText,
  isComposingEvent,
  useNotify,
  type Freshness,
} from "@ankotti/admin-ui";
import { PcDacEqModePanel } from "./PcDacEqModePanel";
import { SoundbarHardwareBlePanel } from "./SoundbarHardwareBlePanel";
import { SoundbarVolumeSection } from "./SoundbarVolumeSection";
import { SpeakerChannelsPanel } from "./SpeakerChannelsPanel";
import type {
  CalibrationReport,
  DiyRoutingConfig,
  LocalOutput,
  MicEndpointInfo,
  PcAudioState,
  ReceiverVolumeItem,
  SoftwareEqConfig,
  SoundbarCommandPayload,
  SoundbarStatus,
  SpeakerChannelsConfig,
  StreamingInfo,
  TuningPresetInfo,
} from "./types";

export interface SoundbarPageProps {
  status: SoundbarStatus | undefined;
  streaming: boolean;
  activeStreams: StreamingInfo[];
  receiverVolumes: ReceiverVolumeItem[];
  volumePct: number;
  allowFullVolume: boolean;
  pcAudio: PcAudioState;
  localOutput: LocalOutput;
  routing: DiyRoutingConfig;
  microphones: MicEndpointInfo[];
  calibrating: boolean;
  metronomeActive: boolean;
  lastCalibration: CalibrationReport | null;
  softwareEq: SoftwareEqConfig;
  tuningPresets: TuningPresetInfo[];
  liveState: Freshness;
  liveTime: number | null;
  onRefresh: (ip?: string) => Promise<void>;
  onVolumeDrag: (pct: number) => void;
  onVolumeCommit: (pct: number) => Promise<void>;
  onToggleAllowFullVolume: (allow: boolean) => Promise<void>;
  onPcVolumeDrag: (pct: number) => void;
  onPcVolumeCommit: (pct: number) => Promise<void>;
  onPcMuteChange: (muted: boolean) => Promise<void>;
  onLocalOutputChange: (output: LocalOutput) => Promise<void>;
  onSyncDelayDrag: (ms: number) => void;
  onSyncDelayCommit: (ms: number) => Promise<void>;
  onAutoCalibrate: (micId?: string | null) => Promise<void>;
  onToggleMetronome: (enabled: boolean) => Promise<void>;
  onSaveAutoSyncTrack: (enabled: boolean) => Promise<void>;
  onSaveCalibrationMic: (micId: string | null) => Promise<void>;
  onSaveSoftwareEq: (next: SoftwareEqConfig) => Promise<void>;
  onSaveSpeakerChannels: (next: SpeakerChannelsConfig) => Promise<void>;
  onTestSpeakerUnit: (unit: string) => Promise<void>;
  onSingleReceiverVolume: (ip: string, port: number, pct: number) => Promise<void>;
  onDisconnectReceiver: (ip: string, port: number) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
  onRoutingUpdated: (next: DiyRoutingConfig) => void;
  onCommand: (cmd: SoundbarCommandPayload) => Promise<SoundbarStatus>;
}

export function SoundbarPage(props: SoundbarPageProps) {
  const notify = useNotify();
  const sb = props.status;
  const volMax = props.allowFullVolume ? 100 : 60;

  const [ipDraft, setIpDraft] = useState(sb?.ip ?? "192.168.5.109");
  const [maxVolDraft, setMaxVolDraft] = useState(sb?.max_volume ?? 75);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sb) return;
    setIpDraft(sb.ip);
    setMaxVolDraft(sb.max_volume);
  }, [sb?.ip, sb?.max_volume]);

  const runCmd = async (cmd: SoundbarCommandPayload, toast?: string) => {
    setBusy(true);
    try {
      await props.onCommand(cmd);
      if (toast) notify(toast);
    } catch (err) {
      notify(errorText(err, "下发回音壁控制指令失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const switchTargetIp = async () => {
    const trimmed = ipDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await props.onRefresh(trimmed);
      notify(`已连接回音壁控制地址 ${trimmed}:8080`);
    } catch (err) {
      notify(errorText(err, "连接指定回音壁 IP 失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const isOnline = sb?.reachable && sb.power === "online";
  const brightnessValue = String(
    sb?.display_brightness === 0
      ? 0
      : (sb?.display_brightness ?? 100) <= 35
        ? 25
        : (sb?.display_brightness ?? 100) <= 75
          ? 50
          : 100,
  );

  return (
    <>
      <PageHeader
        title="回音壁遥控、自动同步校准与全能调音台"
        description="实时掌控电脑与 TCL Q95K 双端主音量、一键麦克风声学校准双端同步、8 大 64 位母带级调音模式与 5 段参量均衡器。"
        actions={
          <>
            <LiveStatus state={props.liveState} dataTime={props.liveTime} />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void props.onRefresh()}>
              <RefreshCw />
              刷新状态
            </Button>
            <Button
              size="sm"
              variant={isOnline ? "outline" : "default"}
              disabled={busy || !sb?.reachable}
              disabledReason={!sb?.reachable ? "当前未能连通回音壁 8080 控制端口" : undefined}
              onClick={() =>
                void runCmd(
                  { cmd: "set_power", online: !isOnline },
                  isOnline ? "回音壁已进入网络待机休眠" : "已唤醒回音壁功放并应用记忆音量",
                )
              }
            >
              <Power />
              {isOnline ? "进入网络待机" : "唤醒回音壁开机"}
            </Button>
          </>
        }
      />

      <SideNavLayout
        label="回音壁遥控与调音分节"
        sections={[
          {
            id: "takeover",
            label: "电视/电脑接管与BLE直控",
            icon: <Tv />,
            content: (
              <SoundbarHardwareBlePanel
                streaming={props.streaming}
                onAfterSceneChange={() => props.onRefresh()}
              />
            ),
          },
          {
            id: "channels",
            label: "单独控制每个音箱与声道",
            icon: <Speaker />,
            content: (
              <SpeakerChannelsPanel
                streaming={props.streaming}
                activeStreams={props.activeStreams}
                receiverVolumes={props.receiverVolumes}
                primaryVolumePct={props.volumePct}
                volMax={volMax}
                pcAudio={props.pcAudio}
                channels={props.routing.speaker_channels}
                onPcVolumeDrag={props.onPcVolumeDrag}
                onPcVolumeCommit={props.onPcVolumeCommit}
                onPcMuteChange={props.onPcMuteChange}
                onPrimaryVolumeDrag={props.onVolumeDrag}
                onPrimaryVolumeCommit={props.onVolumeCommit}
                onSingleReceiverVolume={props.onSingleReceiverVolume}
                onDisconnectReceiver={props.onDisconnectReceiver}
                onSaveChannels={props.onSaveSpeakerChannels}
                onTestUnit={props.onTestSpeakerUnit}
              />
            ),
          },
          {
            id: "eq",
            label: "8 大调音模式与均衡器",
            icon: <SlidersHorizontal />,
            content: (
              <PcDacEqModePanel
                busy={busy}
                pcAudio={props.pcAudio}
                routing={props.routing}
                softwareEq={props.softwareEq}
                tuningPresets={props.tuningPresets}
                onRoutingUpdated={props.onRoutingUpdated}
                onSaveSoftwareEq={props.onSaveSoftwareEq}
                onApplyTuningPreset={props.onApplyTuningPreset}
              />
            ),
          },
          {
            id: "volume",
            label: "双端音量与自动同步校准",
            icon: <Volume2 />,
            content: (
              <SoundbarVolumeSection
                sb={sb}
                busy={busy}
                streaming={props.streaming}
                volumePct={props.volumePct}
                volMax={volMax}
                maxVolDraft={maxVolDraft}
                allowFullVolume={props.allowFullVolume}
                pcAudio={props.pcAudio}
                localOutput={props.localOutput}
                routing={props.routing}
                microphones={props.microphones}
                calibrating={props.calibrating}
                metronomeActive={props.metronomeActive}
                lastCalibration={props.lastCalibration}
                onMaxVolDraftChange={setMaxVolDraft}
                onVolumeDrag={props.onVolumeDrag}
                onVolumeCommit={props.onVolumeCommit}
                onToggleAllowFullVolume={props.onToggleAllowFullVolume}
                onPcVolumeDrag={props.onPcVolumeDrag}
                onPcVolumeCommit={props.onPcVolumeCommit}
                onPcMuteChange={props.onPcMuteChange}
                onLocalOutputChange={props.onLocalOutputChange}
                onSyncDelayDrag={props.onSyncDelayDrag}
                onSyncDelayCommit={props.onSyncDelayCommit}
                onAutoCalibrate={props.onAutoCalibrate}
                onToggleMetronome={props.onToggleMetronome}
                onSaveAutoSyncTrack={props.onSaveAutoSyncTrack}
                onSaveCalibrationMic={props.onSaveCalibrationMic}
                onRunCmd={runCmd}
              />
            ),
          },
          {
            id: "power",
            label: "硬件状态与电源",
            icon: <Activity />,
            content: (
              <Panel title="TCL Q95K 硬件在线状态" description="推流启动前会自动检测网络待机状态并唤醒功放。">
                {sb && !sb.reachable && (
                  <InlineAlert
                    tone="warning"
                    title={`暂未连通回音壁控制接口 (${sb.ip}:8080)`}
                    action={
                      <Button size="sm" variant="outline" onClick={() => void switchTargetIp()}>
                        重试连接
                      </Button>
                    }
                  >
                    请确认电脑与 TCL Q95K 处于同一局域网，或在下方核对回音壁 IP。
                  </InlineAlert>
                )}
                <DescriptionList
                  columns={3}
                  items={[
                    { label: "回音壁型号", value: sb?.model ?? "—" },
                    {
                      label: "控制接口",
                      value: sb ? (
                        <CopyableValue variant="inline" value={`${sb.ip}:8080`} label="回音壁控制端口地址" />
                      ) : (
                        "—"
                      ),
                    },
                    {
                      label: "功放电源状态",
                      value: !sb?.reachable ? (
                        <StatusBadge tone="danger">离线不可达</StatusBadge>
                      ) : isOnline ? (
                        <StatusBadge tone="success">功放已唤醒 (Online)</StatusBadge>
                      ) : (
                        <StatusBadge tone="warning">网络待机 (Standby)</StatusBadge>
                      ),
                    },
                    {
                      label: "前面板物理音量",
                      value: sb?.reachable
                        ? `${props.volumePct}% / 硬件上限 ${sb.max_volume}%${sb.muted ? "（静音中）" : ""}`
                        : "—",
                    },
                    {
                      label: "当前数字调音曲线",
                      value: `低音炮 ${props.softwareEq.bass_db >= 0 ? `+${props.softwareEq.bass_db}` : props.softwareEq.bass_db} dB · 高音 ${props.softwareEq.treble_db >= 0 ? `+${props.softwareEq.treble_db}` : props.softwareEq.treble_db} dB · 声场 ${props.softwareEq.stereo_width}%`,
                    },
                    {
                      label: "双端同步对齐补偿",
                      value: `本机延后 ${props.routing.sync_delay_ms} ms`,
                    },
                  ]}
                />
              </Panel>
            ),
          },
          {
            id: "display",
            label: "前面板屏显与地址",
            icon: <Monitor />,
            content: (
              <Panel
                title="前面板 LED 显示屏与局域网控制地址"
                description="夜间听歌或观影时可一键调暗或熄灭回音壁正面 LED 字符屏。"
              >
                <FormSection>
                  <FormField label="前面板 LED 屏幕亮度" htmlFor="sb-led-brightness">
                    <SegmentedControl
                      label="前面板 LED 屏幕亮度"
                      disabled={!sb?.reachable || busy}
                      value={brightnessValue}
                      onValueChange={(v) =>
                        void runCmd(
                          { cmd: "set_display_brightness", brightness: Number(v) },
                          `前面板 LED 亮度已设为 ${v}%`,
                        )
                      }
                      options={[
                        { value: "0", label: "熄屏 (0%)" },
                        { value: "25", label: "微亮 (25%)" },
                        { value: "50", label: "柔和 (50%)" },
                        { value: "100", label: "明亮 (100%)" },
                      ]}
                    />
                  </FormField>
                  <FormField label="待机时保留状态显示" htmlFor="sb-standby-screen">
                    <Switch
                      id="sb-standby-screen"
                      checked={Boolean(sb?.standby_display)}
                      disabled={!sb?.reachable || busy}
                      onCheckedChange={(enabled) =>
                        void runCmd({ cmd: "set_standby_display", enabled })
                      }
                    />
                  </FormField>
                  <FormField label="回音壁局域网 IP 地址" htmlFor="sb-target-ip" full>
                    <InputGroup
                      end={
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void switchTargetIp()}>
                          切换并读取
                        </Button>
                      }
                    >
                      <Input
                        id="sb-target-ip"
                        value={ipDraft}
                        placeholder="192.168.5.109"
                        onChange={(e) => setIpDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (isComposingEvent(e)) return;
                          if (e.key === "Enter") void switchTargetIp();
                        }}
                      />
                    </InputGroup>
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
