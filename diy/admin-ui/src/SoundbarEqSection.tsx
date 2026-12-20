import {
  ChoiceTiles,
  FormField,
  FormSection,
  Panel,
  Slider,
  Switch,
} from "@ankotti/admin-ui";
import type { SoundbarCommandPayload, SoundbarStatus } from "./types";

export type SceneId = "reference" | "music" | "cinema" | "night" | "custom";

export function detectScene(sb: SoundbarStatus): SceneId {
  if (sb.bass === 0 && sb.treble === 0 && !sb.loudness) return "reference";
  if (sb.bass === 2 && sb.treble === 1.5 && sb.loudness) return "music";
  if (sb.bass === 5 && sb.treble === 3 && sb.loudness && sb.postprocessing) return "cinema";
  if (sb.bass === -4 && sb.treble === 0 && sb.loudness && sb.max_volume <= 45) return "night";
  return "custom";
}

export function SoundbarEqSection(props: {
  sb: SoundbarStatus | undefined;
  busy: boolean;
  bassDraft: number;
  trebleDraft: number;
  balanceDraft: number;
  onBassChange: (val: number) => void;
  onTrebleChange: (val: number) => void;
  onBalanceChange: (val: number) => void;
  onApplyScene: (scene: SceneId) => Promise<void>;
  onRunCmd: (cmd: SoundbarCommandPayload, toast?: string) => Promise<void>;
}) {
  const { sb, busy } = props;
  const activeScene = sb ? detectScene(sb) : "reference";

  return (
    <Panel
      title="声学场景与高低音 DSP 调校"
      description="直接控制 TCL Q95K 内置 DSP 的独立低音炮增益（Bass）、高音清晰度（Treble）、声道平衡与等响度补偿。"
    >
      <FormSection>
        <FormField label="一键声学场景预设" htmlFor="sb-scene-tiles" full>
          <ChoiceTiles
            id="sb-scene-tiles"
            label="一键声学场景预设"
            columns={4}
            value={activeScene === "custom" ? "music" : activeScene}
            onValueChange={(val) => void props.onApplyScene(val as SceneId)}
            options={[
              {
                value: "reference",
                label: "标准原声",
                hint: "高低音 0 dB 平直直通，还原录音室原始混音",
              },
              {
                value: "music",
                label: "音乐 Hi-Fi（推荐）",
                hint: "低音 +2 dB · 高音 +1.5 dB · 开启等响度，人声通透饱满",
              },
              {
                value: "cinema",
                label: "影院澎湃",
                hint: "低音 +5 dB · 高音 +3 dB · 开启环绕后处理，强化低音炮下潜",
              },
              {
                value: "night",
                label: "夜间轻音",
                hint: "低音 -4 dB 收敛低频穿墙震动，上限保护锁 45",
              },
            ]}
          />
        </FormField>
        <FormField
          label="低音炮增益 (Bass)"
          htmlFor="sb-bass"
          hint="范围 -10 dB 至 +10 dB（步进 0.5 dB）"
        >
          <Slider
            id="sb-bass"
            label="低音炮增益"
            min={-10}
            max={10}
            step={0.5}
            unit=" dB"
            withInput
            disabled={!sb?.reachable}
            value={props.bassDraft}
            onChange={props.onBassChange}
            onCommit={(v) => void props.onRunCmd({ cmd: "set_bass", bass: v })}
          />
        </FormField>
        <FormField
          label="高音增益 (Treble)"
          htmlFor="sb-treble"
          hint="范围 -10 dB 至 +10 dB（步进 0.5 dB）"
        >
          <Slider
            id="sb-treble"
            label="高音增益"
            min={-10}
            max={10}
            step={0.5}
            unit=" dB"
            withInput
            disabled={!sb?.reachable}
            value={props.trebleDraft}
            onChange={props.onTrebleChange}
            onCommit={(v) => void props.onRunCmd({ cmd: "set_treble", treble: v })}
          />
        </FormField>
        <FormField
          label="左右声道平衡 (Balance)"
          htmlFor="sb-balance"
          hint="0 为居中对称，负值偏左，正值偏右"
        >
          <Slider
            id="sb-balance"
            label="左右声道平衡"
            min={-10}
            max={10}
            step={0.5}
            unit=" dB"
            withInput
            disabled={!sb?.reachable}
            value={props.balanceDraft}
            onChange={props.onBalanceChange}
            onCommit={(v) => void props.onRunCmd({ cmd: "set_balance", balance: v })}
          />
        </FormField>
        <FormField
          label="等响度动态补偿 (Loudness)"
          htmlFor="sb-loudness"
          hint="中小音量下自动补偿人耳对高低频的听感衰减"
        >
          <Switch
            id="sb-loudness"
            checked={Boolean(sb?.loudness)}
            disabled={!sb?.reachable || busy}
            onCheckedChange={(enabled) => void props.onRunCmd({ cmd: "set_loudness", enabled })}
          />
        </FormField>
        <FormField
          label="硬件均衡器总开关 (EQ)"
          htmlFor="sb-eq"
          hint="关闭后将旁路高低音增益设置"
        >
          <Switch
            id="sb-eq"
            checked={Boolean(sb?.eq_enabled)}
            disabled={!sb?.reachable || busy}
            onCheckedChange={(enabled) => void props.onRunCmd({ cmd: "set_eq", enabled })}
          />
        </FormField>
        <FormField
          label="空间声场后处理 (Postprocessing)"
          htmlFor="sb-postproc"
          hint="TCL Q95K 多声道虚拟声场扩展开关"
        >
          <Switch
            id="sb-postproc"
            checked={Boolean(sb?.postprocessing)}
            disabled={!sb?.reachable || busy}
            onCheckedChange={(enabled) =>
              void props.onRunCmd({ cmd: "set_postprocessing", enabled })
            }
          />
        </FormField>
      </FormSection>
    </Panel>
  );
}
