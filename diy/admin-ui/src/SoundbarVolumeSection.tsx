import { Play, SkipBack, SkipForward, Sparkles } from "lucide-react";
import {
  Button,
  ButtonGroup,
  Choice,
  FormField,
  FormSection,
  InlineAlert,
  Panel,
  SegmentedControl,
  Slider,
  Switch,
} from "@ankotti/admin-ui";
import type {
  CalibrationReport,
  DiyRoutingConfig,
  LocalOutput,
  MicEndpointInfo,
  PcAudioState,
  SoundbarCommandPayload,
  SoundbarStatus,
} from "./types";

export function SoundbarVolumeSection(props: {
  sb: SoundbarStatus | undefined;
  busy: boolean;
  streaming: boolean;
  volumePct: number;
  volMax: number;
  maxVolDraft: number;
  allowFullVolume: boolean;
  pcAudio: PcAudioState;
  localOutput: LocalOutput;
  routing: DiyRoutingConfig;
  microphones: MicEndpointInfo[];
  calibrating: boolean;
  metronomeActive: boolean;
  lastCalibration: CalibrationReport | null;
  onMaxVolDraftChange: (val: number) => void;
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
  onRunCmd: (cmd: SoundbarCommandPayload, toast?: string) => Promise<void>;
}) {
  const { sb, busy } = props;

  const micOptions = [
    { value: "__auto__", label: "自动选择本机物理麦克风（推荐）" },
    ...props.microphones
      .filter((m) => !m.is_virtual)
      .map((m) => ({ value: m.id, label: m.name })),
  ];

  return (
    <>
      <Panel
        title="回音壁与电脑双端主音量实时直控"
        description="拖动滑块时通过 AirPlay RTSP SET_PARAMETER 与 8080 StreamSDK 双通道实时调音；默认 20% 初始记忆与 60% 防炸音保护。"
        actions={
          <ButtonGroup label="音量微调与播放控制">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void props.onVolumeCommit(Math.max(0, props.volumePct - 3))}
            >
              音量 -3
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void props.onVolumeCommit(Math.min(props.volMax, props.volumePct + 3))}
            >
              音量 +3
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !sb?.reachable}
              onClick={() => void props.onRunCmd({ cmd: "media_transport", action: "previous" })}
            >
              <SkipBack />
              上一曲
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !sb?.reachable}
              onClick={() => void props.onRunCmd({ cmd: "media_transport", action: "playPause" })}
            >
              <Play />
              播放 / 暂停
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !sb?.reachable}
              onClick={() => void props.onRunCmd({ cmd: "media_transport", action: "next" })}
            >
              <SkipForward />
              下一曲
            </Button>
          </ButtonGroup>
        }
      >
        <FormSection>
          <FormField
            label={`回音壁物理主音量 (0–${props.volMax}%)`}
            htmlFor="sb-master-vol"
            hint="拖动过程中实时调节回音壁真实响度并自动持久化记忆"
          >
            <Slider
              id="sb-master-vol"
              label="回音壁物理主音量"
              min={0}
              max={props.volMax}
              step={1}
              unit="%"
              withInput
              value={props.volumePct}
              onChange={props.onVolumeDrag}
              onCommit={(v) => void props.onVolumeCommit(v)}
            />
          </FormField>

          <FormField
            label="电脑本机主音量 (0–100%)"
            htmlFor="pc-master-vol"
            hint="拖动过程中实时驱动 Windows 物理声卡主音量"
          >
            <Slider
              id="pc-master-vol"
              label="电脑本机主音量"
              min={0}
              max={100}
              step={1}
              unit="%"
              withInput
              value={props.pcAudio.volume_pct}
              onChange={props.onPcVolumeDrag}
              onCommit={(v) => void props.onPcVolumeCommit(v)}
            />
          </FormField>

          <FormField label="回音壁三重瞬时静音" htmlFor="sb-mute-switch">
            <Switch
              id="sb-mute-switch"
              checked={Boolean(sb?.muted)}
              disabled={busy}
              onCheckedChange={(muted) =>
                void props.onRunCmd(
                  { cmd: "set_mute", muted },
                  muted ? "回音壁已即时静音" : "回音壁已恢复发声",
                )
              }
            />
          </FormField>

          <FormField label="电脑本机硬件静音" htmlFor="pc-mute-switch">
            <Switch
              id="pc-mute-switch"
              checked={props.pcAudio.muted}
              onCheckedChange={(muted) => void props.onPcMuteChange(muted)}
            />
          </FormField>

          <FormField
            label="解锁 60% 软件安全音量限制（允许调至 100%）"
            htmlFor="unlock-full-vol"
            hint="日常默认锁定 60% 防止误触炸音；需要满量程输出时可打开"
          >
            <Switch
              id="unlock-full-vol"
              checked={props.allowFullVolume}
              onCheckedChange={(allow) => void props.onToggleAllowFullVolume(allow)}
            />
          </FormField>

          <FormField
            label="回音壁硬件最大音量上限 (player:maxVolume)"
            htmlFor="sb-max-vol"
            hint="写入回音壁固件的物理音量天花板"
          >
            <Slider
              id="sb-max-vol"
              label="回音壁硬件最大音量上限"
              min={20}
              max={100}
              step={5}
              unit="%"
              withInput
              disabled={!sb?.reachable}
              value={props.maxVolDraft}
              onChange={props.onMaxVolDraftChange}
              onCommit={(v) =>
                void props.onRunCmd(
                  { cmd: "set_max_volume", max_volume: v },
                  `回音壁硬件音量上限已设为 ${v}%`,
                )
              }
            />
          </FormField>
        </FormSection>
      </Panel>

      <Panel
        title="电脑 + 回音壁双端声音同步与麦克风自动校准"
        description="开启麦克风自动校准后，系统会依次向电脑音箱和 TCL Q95K 发射 100ms 线性调频扫频脉冲，通过匹配滤波互相关自动测算两台设备的声波到达时间差并精准对齐。"
        actions={
          <>
            <Button
              size="sm"
              variant={props.metronomeActive ? "default" : "outline"}
              disabled={!props.streaming}
              onClick={() => void props.onToggleMetronome(!props.metronomeActive)}
            >
              {props.metronomeActive ? "停止同步节拍声" : "播放同步节拍声"}
            </Button>
            <Button
              size="sm"
              disabled={!props.streaming || props.calibrating}
              disabledReason={!props.streaming ? "请先连接回音壁推流后再运行自动声学校准" : undefined}
              onClick={() => void props.onAutoCalibrate(props.routing.calibration_mic_id)}
            >
              <Sparkles />
              {props.calibrating ? "正在采样校准中…" : "一键自动声学校准"}
            </Button>
          </>
        }
      >
        {props.lastCalibration && (
          <InlineAlert
            tone={props.lastCalibration.method === "mic_acoustic" ? "success" : "info"}
            title={
              props.lastCalibration.method === "mic_acoustic"
                ? "麦克风实测声学校准已完成"
                : "硬件链路延迟自动对齐已生效"
            }
          >
            {props.lastCalibration.message}
          </InlineAlert>
        )}
        <FormSection>
          <FormField label="双端出声模式" htmlFor="sb-page-output" full>
            <SegmentedControl
              label="双端出声模式"
              value={props.localOutput}
              onValueChange={(v) => void props.onLocalOutputChange(v)}
              options={[
                { value: "sync", label: "电脑 + 回音壁 精准同步播放" },
                { value: "soundbar_only", label: "只让回音壁响（电脑自动静音）" },
              ]}
            />
          </FormField>

          <FormField
            label="自动拾音校准麦克风"
            htmlFor="cal-mic-choice"
            hint="校准时请开启麦克风并放在您平时听歌的位置（若未开启麦克风将自动使用硬件链路模型校准）"
          >
            <Choice
              label="自动拾音校准麦克风"
              value={props.routing.calibration_mic_id ?? "__auto__"}
              onChange={(val) =>
                void props.onSaveCalibrationMic(val === "__auto__" ? null : val)
              }
              options={micOptions}
            />
          </FormField>

          <FormField
            label="切换缓冲档位时自动联动更新同步延迟"
            htmlFor="auto-sync-track"
            hint="开启后当您在 250ms–2000ms 之间切换无线缓冲时，双端同步延迟会自动保持对齐"
          >
            <Switch
              id="auto-sync-track"
              checked={props.routing.auto_sync_track}
              onCheckedChange={(enabled) => void props.onSaveAutoSyncTrack(enabled)}
            />
          </FormField>

          <FormField
            label="电脑本机延迟对齐补偿 (0–2000 ms 拖动实时生效)"
            htmlFor="sync-delay-slider"
            hint={`当前本机延后 ${props.routing.sync_delay_ms} ms 与回音壁对齐（拖动滑块或直接输入 0–2000 数值无需重启流，即时生效）`}
            full
          >
            <Slider
              id="sync-delay-slider"
              label="电脑本机延迟对齐补偿"
              min={0}
              max={2000}
              step={5}
              unit=" ms"
              withInput
              value={props.routing.sync_delay_ms}
              onChange={props.onSyncDelayDrag}
              onCommit={(v) => void props.onSyncDelayCommit(v)}
            />
          </FormField>
        </FormSection>
      </Panel>
    </>
  );
}
