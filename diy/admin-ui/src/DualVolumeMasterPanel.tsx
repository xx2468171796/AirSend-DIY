import { AppWindow, SlidersHorizontal } from "lucide-react";
import {
  Button,
  Choice,
  FormField,
  FormSection,
  Panel,
  SegmentedControl,
  Slider,
  Switch,
} from "@ankotti/admin-ui";
import type {
  DiyRoutingConfig,
  LocalOutput,
  PcAudioState,
  RoutingMode,
  SoundbarStatus,
  TuningPresetInfo,
} from "./types";

export function DualVolumeMasterPanel(props: {
  streaming: boolean;
  volumePct: number;
  volMax: number;
  pcAudio: PcAudioState;
  localOutput: LocalOutput;
  routing: DiyRoutingConfig;
  tuningPresets: TuningPresetInfo[];
  soundbar: SoundbarStatus | undefined;
  onOutputSwitch: (val: string) => Promise<void>;
  onVolumePreview: (pct: number) => void;
  onVolumeCommit: (pct: number) => Promise<void>;
  onSoundbarMuteChange: (muted: boolean) => Promise<void>;
  onPcVolumePreview: (pct: number) => void;
  onPcVolumeCommit: (pct: number) => Promise<void>;
  onPcMuteChange: (muted: boolean) => Promise<void>;
  onQuickRoutingChange: (mode: RoutingMode) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
  onNavigate: (tabId: string) => void;
}) {
  const outputSelectorValue = !props.streaming
    ? "pc_only"
    : props.localOutput === "sync"
      ? "both"
      : "soundbar_only";

  const selectedAppsSummary =
    props.routing.selected_apps.map((a) => a.display_name).join("、") || "QQ 音乐";

  return (
    <Panel
      title="双端出声、双音量与调音快捷总控"
      description="所有开关与滑块在播放途中均零断连即时生效；点击右上角可打开完整 5 段数字均衡器与 Q95K 功放遥控台。"
      actions={
        <>
          <Button size="sm" variant="outline" onClick={() => props.onNavigate("routing")}>
            <AppWindow />
            选择单独播放的软件 ({props.routing.selected_apps.length})
          </Button>
          <Button size="sm" onClick={() => props.onNavigate("soundbar")}>
            <SlidersHorizontal />
            打开全能调音台与硬件遥控
          </Button>
        </>
      }
    >
      <FormSection>
        <FormField
          label="谁来出声（支持电脑与回音壁同时播放）"
          htmlFor="dual-output-mode"
          hint="播放途中可随时在「电脑 + 回音壁同时响」与「只让回音壁响」之间无感秒切"
          full
        >
          <SegmentedControl
            label="谁来出声"
            value={outputSelectorValue}
            onValueChange={(val) => void props.onOutputSwitch(val)}
            options={[
              { value: "both", label: "电脑 + 回音壁 同时播放" },
              { value: "soundbar_only", label: "只让回音壁响（电脑静音）" },
              { value: "pc_only", label: "只让电脑响（停止推流）" },
            ]}
          />
        </FormField>

        <FormField
          label={`回音壁主音量（0–${props.volMax}%，默认 20% 自动记忆）`}
          htmlFor="sb-home-vol"
          hint="直接同步 TCL Q95K 前面板物理音量，重连绝不跳回 80%"
        >
          <Slider
            id="sb-home-vol"
            label="回音壁主音量"
            min={0}
            max={props.volMax}
            step={1}
            unit="%"
            withInput
            value={props.volumePct}
            onChange={props.onVolumePreview}
            onCommit={(val) => void props.onVolumeCommit(val)}
          />
        </FormField>

        <FormField
          label="电脑本机音量（0–100% 独立调节）"
          htmlFor="pc-home-vol"
          hint={
            props.pcAudio.muted
              ? "当前电脑已静音；切到「电脑 + 回音壁 同时播放」或关闭下方静音即可双端同响"
              : "直接控制电脑声卡主音量，无需切去系统托盘调节"
          }
        >
          <Slider
            id="pc-home-vol"
            label="电脑本机音量"
            min={0}
            max={100}
            step={1}
            unit="%"
            withInput
            value={props.pcAudio.volume_pct}
            onChange={props.onPcVolumePreview}
            onCommit={(val) => void props.onPcVolumeCommit(val)}
          />
        </FormField>

        <FormField
          label="播放哪些软件的声音（实时热切换）"
          htmlFor="quick-routing-mode"
          hint={
            props.routing.mode === "selected_apps"
              ? `当前仅播放：${selectedAppsSummary}（点右上「选择单独播放的软件」可改名单）`
              : "切到「只播已选软件」即可单独只投 QQ 音乐等指定程序"
          }
        >
          <SegmentedControl
            label="播放哪些软件的声音"
            value={props.routing.mode}
            onValueChange={(mode) => void props.onQuickRoutingChange(mode)}
            options={[
              { value: "system_all", label: "整机全部声音" },
              { value: "selected_apps", label: "只播已选软件" },
              { value: "exclude_apps", label: "排除微信等" },
            ]}
          />
        </FormField>

        <FormField
          label="一键调音模式（数字 5 段 EQ + 回音壁功放联动）"
          htmlFor="quick-tuning-choice"
          hint="切换后立即改变推流音色并同步调节 Q95K 低音炮与高音增益"
        >
          <Choice
            label="一键调音模式"
            value={props.routing.software_eq.preset}
            onChange={(val) => {
              if (val !== "custom") void props.onApplyTuningPreset(val);
              else props.onNavigate("soundbar");
            }}
            options={[
              ...props.tuningPresets.map((p) => ({
                value: p.id,
                label: `${p.label} — ${p.description}`,
              })),
              ...(props.routing.software_eq.preset === "custom"
                ? [{ value: "custom", label: "自定义 5 段均衡曲线（前往调音台微调）" }]
                : []),
            ]}
          />
        </FormField>

        <FormField label="回音壁静音开关" htmlFor="home-sb-mute">
          <Switch
            id="home-sb-mute"
            checked={Boolean(props.soundbar?.muted)}
            disabled={!props.soundbar?.reachable}
            onCheckedChange={(m) => void props.onSoundbarMuteChange(m)}
          />
        </FormField>

        <FormField label="电脑本机静音开关" htmlFor="home-pc-mute">
          <Switch
            id="home-pc-mute"
            checked={props.pcAudio.muted}
            onCheckedChange={(m) => void props.onPcMuteChange(m)}
          />
        </FormField>
      </FormSection>
    </Panel>
  );
}
