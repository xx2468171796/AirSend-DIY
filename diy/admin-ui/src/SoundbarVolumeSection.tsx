import { Play, SkipBack, SkipForward } from "lucide-react";
import {
  Button,
  ButtonGroup,
  FormField,
  FormSection,
  Panel,
  SegmentedControl,
  Slider,
  Switch,
} from "@ankotti/admin-ui";
import type {
  LocalOutput,
  PcAudioState,
  SoundbarCommandPayload,
  SoundbarStatus,
} from "./types";

export function SoundbarVolumeSection(props: {
  sb: SoundbarStatus | undefined;
  busy: boolean;
  volumePct: number;
  volMax: number;
  maxVolDraft: number;
  allowFullVolume: boolean;
  pcAudio: PcAudioState;
  localOutput: LocalOutput;
  onMaxVolDraftChange: (val: number) => void;
  onVolumePreview: (pct: number) => void;
  onVolumeCommit: (pct: number) => Promise<void>;
  onToggleAllowFullVolume: (allow: boolean) => Promise<void>;
  onPcVolumePreview: (pct: number) => void;
  onPcVolumeCommit: (pct: number) => Promise<void>;
  onPcMuteChange: (muted: boolean) => Promise<void>;
  onLocalOutputChange: (output: LocalOutput) => Promise<void>;
  onRunCmd: (cmd: SoundbarCommandPayload, toast?: string) => Promise<void>;
}) {
  const { sb, busy } = props;

  return (
    <Panel
      title="回音壁与电脑双端主音量独立直控"
      description="支持电脑与回音壁同时发声；默认开启 20% 初始记忆与 60% 安全防炸音上限，也可随时解锁 100% 满量程。"
      actions={
        <ButtonGroup label="音量微调与播放控制">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !sb?.reachable}
            onClick={() => void props.onRunCmd({ cmd: "step_volume", delta: -2 })}
          >
            音量 -2
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !sb?.reachable}
            onClick={() => void props.onRunCmd({ cmd: "step_volume", delta: 2 })}
          >
            音量 +2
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
          label="双端出声模式"
          htmlFor="sb-page-output"
          hint="播放途中零断连实时切换电脑音箱是否与回音壁一起响"
          full
        >
          <SegmentedControl
            label="双端出声模式"
            value={props.localOutput}
            onValueChange={(v) => void props.onLocalOutputChange(v)}
            options={[
              { value: "sync", label: "电脑 + 回音壁 同时播放" },
              { value: "soundbar_only", label: "只让回音壁响（电脑自动静音）" },
            ]}
          />
        </FormField>

        <FormField
          label={`回音壁物理主音量 (0–${props.volMax}%)`}
          htmlFor="sb-master-vol"
          hint="与机身前面板 LED 音量数字严格对应，自动持久化记忆，重连绝不跳回 80%"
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
            onChange={props.onVolumePreview}
            onCommit={(v) => void props.onVolumeCommit(v)}
          />
        </FormField>

        <FormField
          label="电脑本机主音量 (0–100%)"
          htmlFor="pc-master-vol"
          hint="直接驱动 Windows 硬件声卡主音量，与回音壁音量互不干扰"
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
            onChange={props.onPcVolumePreview}
            onCommit={(v) => void props.onPcVolumeCommit(v)}
          />
        </FormField>

        <FormField
          label="回音壁功放硬件静音"
          htmlFor="sb-mute-switch"
          hint="直接静音回音壁功放，保持无线连接不断开"
        >
          <Switch
            id="sb-mute-switch"
            checked={Boolean(sb?.muted)}
            disabled={!sb?.reachable || busy}
            onCheckedChange={(muted) =>
              void props.onRunCmd(
                { cmd: "set_mute", muted },
                muted ? "回音壁已硬件静音" : "回音壁已恢复出声",
              )
            }
          />
        </FormField>

        <FormField
          label="电脑本机硬件静音"
          htmlFor="pc-mute-switch"
          hint="关闭静音即可让电脑音箱/耳机与回音壁同步发声"
        >
          <Switch
            id="pc-mute-switch"
            checked={props.pcAudio.muted}
            onCheckedChange={(muted) => void props.onPcMuteChange(muted)}
          />
        </FormField>

        <FormField
          label="解锁 60% 软件安全音量限制（允许调至 100%）"
          htmlFor="unlock-full-vol"
          hint="日常默认锁定 60% 防止误触炸音；大空间聚会需要更高音量时可打开"
        >
          <Switch
            id="unlock-full-vol"
            checked={props.allowFullVolume}
            onCheckedChange={(allow) => void props.onToggleAllowFullVolume(allow)}
          />
        </FormField>

        <FormField
          label="回音壁硬件最大音量保护上限 (player:maxVolume)"
          htmlFor="sb-max-vol"
          hint="写入回音壁固件的物理音量天花板，任何手机或电脑误触都无法超过此值"
        >
          <Slider
            id="sb-max-vol"
            label="回音壁硬件最大音量保护上限"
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
  );
}
