import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  Button,
  ChoiceTiles,
  FormField,
  FormSection,
  Panel,
  Slider,
  Switch,
} from "@ankotti/admin-ui";
import type { SoftwareEqConfig, TuningPresetInfo } from "./types";

const BAND_META: readonly { label: string; hint: string }[] = [
  { label: "60 Hz 超重低音极低频", hint: "控制无线低音炮下潜深度与大鼓空气震动感" },
  { label: "230 Hz 中低频温暖度", hint: "控制男声胸腔共鸣、大提琴与贝斯厚实度" },
  { label: "910 Hz 人声核心结像", hint: "控制歌手站位远近、人声饱满度与主奏乐器密度" },
  { label: "3.6 kHz 吐字与乐器明亮度", hint: "控制唇齿细节、吉他拨弦与钢琴清脆泛音" },
  { label: "14 kHz 空气感超高频", hint: "控制空间通透感、镲片光泽与女声丝滑延伸" },
];

export function SoundbarEqSection(props: {
  busy: boolean;
  softwareEq: SoftwareEqConfig;
  tuningPresets: TuningPresetInfo[];
  onSaveSoftwareEq: (next: SoftwareEqConfig) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
}) {
  const { busy, softwareEq } = props;
  const [draft, setDraft] = useState<SoftwareEqConfig>(softwareEq);
  const dragTickRef = useRef(0);

  useEffect(() => {
    setDraft(softwareEq);
  }, [softwareEq]);

  const pushThrottled = (next: SoftwareEqConfig, force = false) => {
    setDraft(next);
    const now = Date.now();
    if (force || now - dragTickRef.current >= 60) {
      dragTickRef.current = now;
      void props.onSaveSoftwareEq(next);
    }
  };

  const updateField = <K extends keyof SoftwareEqConfig>(
    key: K,
    val: SoftwareEqConfig[K],
    force = false,
  ) => {
    const next: SoftwareEqConfig = {
      ...draft,
      enabled: key === "enabled" ? Boolean(val) : true,
      preset: key === "enabled" ? draft.preset : "custom",
      [key]: val,
    };
    pushThrottled(next, force);
  };

  const updateBand = (idx: number, val: number, force = false) => {
    const nextBands = [...draft.bands_db] as [number, number, number, number, number];
    nextBands[idx] = val;
    pushThrottled(
      {
        ...draft,
        enabled: true,
        preset: "custom",
        bands_db: nextBands,
      },
      force,
    );
  };

  return (
    <>
      <Panel
        title="8 大全能声学调音模式（64 位实时母带 DSP · 电脑与回音壁同步生效）"
        description="绕过 TCL Q95K 固件被锁死的 8080 音调空节点，由本机 44.1kHz 64-bit 双精度 Biquad + M/S 声场扩展 + 软限幅防破音引擎实时渲染，点选即刻明显变音！"
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void props.onApplyTuningPreset("reference")}
          >
            <RotateCcw />
            一键归零原声直通
          </Button>
        }
      >
        <FormSection>
          <FormField label="点击即刻切换调音风格" htmlFor="tuning-preset-tiles" full>
            <ChoiceTiles
              id="tuning-preset-tiles"
              label="点击即刻切换调音风格"
              columns={4}
              value={draft.preset === "custom" ? "hifi_music" : draft.preset}
              onValueChange={(id) => void props.onApplyTuningPreset(id)}
              options={props.tuningPresets.map((p) => ({
                value: p.id,
                label: p.label,
                hint: p.description,
              }))}
            />
          </FormField>

          <FormField
            label="实时数字调音总开关"
            htmlFor="sw-eq-enabled"
            hint="关闭后 PCM 音频帧 100% 比特级无损旁路直通，可随时开关对比调音前后听感"
          >
            <Switch
              id="sw-eq-enabled"
              checked={draft.enabled}
              onCheckedChange={(enabled) => updateField("enabled", enabled, true)}
            />
          </FormField>

          <FormField
            label="中小音量等响度动态补偿 (Loudness)"
            htmlFor="sw-eq-loudness"
            hint="在 15%–25% 日常音量下自动补偿人耳对超低频 (+3.5dB) 与极高频 (+2.5dB) 的敏感度衰减"
          >
            <Switch
              id="sw-eq-loudness"
              checked={draft.loudness}
              disabled={!draft.enabled}
              onCheckedChange={(loudness) => updateField("loudness", loudness, true)}
            />
          </FormField>

          <FormField
            label="低音炮重击增益 (90 Hz Sub-Bass Punch)"
            htmlFor="sw-bass-punch"
            hint="拖动即刻改变无线低音炮锤击力度 (-12 ~ +12 dB，内置软限幅绝不破音)"
          >
            <Slider
              id="sw-bass-punch"
              label="低音炮重击增益"
              min={-12}
              max={12}
              step={0.5}
              unit=" dB"
              withInput
              disabled={!draft.enabled}
              value={draft.bass_db}
              onChange={(v) => updateField("bass_db", v, false)}
              onCommit={(v) => updateField("bass_db", v, true)}
            />
          </FormField>

          <FormField
            label="高音清脆通透增益 (6.5 kHz Brilliance)"
            htmlFor="sw-treble-shelf"
            hint="拖动即刻提升人声泛音、弦乐光泽度与空气解析力 (-12 ~ +12 dB)"
          >
            <Slider
              id="sw-treble-shelf"
              label="高音清脆通透增益"
              min={-12}
              max={12}
              step={0.5}
              unit=" dB"
              withInput
              disabled={!draft.enabled}
              value={draft.treble_db}
              onChange={(v) => updateField("treble_db", v, false)}
              onCommit={(v) => updateField("treble_db", v, true)}
            />
          </FormField>

          <FormField
            label="M/S 环绕立体声场宽度 (50%–200%)"
            htmlFor="sw-stereo-width"
            hint="100% 为原始声场；调至 135%–160% 可显著拓宽回音壁左右环绕包围感"
          >
            <Slider
              id="sw-stereo-width"
              label="环绕立体声场宽度"
              min={50}
              max={200}
              step={5}
              unit="%"
              withInput
              disabled={!draft.enabled}
              value={draft.stereo_width}
              onChange={(v) => updateField("stereo_width", v, false)}
              onCommit={(v) => updateField("stereo_width", v, true)}
            />
          </FormField>

          <FormField
            label="左右声道平衡 (Balance)"
            htmlFor="sw-balance"
            hint="0 为居中对称，负值偏左声道，正值偏右声道"
          >
            <Slider
              id="sw-balance"
              label="左右声道平衡"
              min={-10}
              max={10}
              step={0.5}
              unit=" dB"
              withInput
              disabled={!draft.enabled}
              value={draft.balance}
              onChange={(v) => updateField("balance", v, false)}
              onCommit={(v) => updateField("balance", v, true)}
            />
          </FormField>
        </FormSection>
      </Panel>

      <Panel
        title="5 段精细参量均衡器 (Graphic / Parametric EQ) 与前置增益"
        description="拖动任意频段滑块在移动过程中即刻实时改变音色曲线（步进 0.5 dB）。"
      >
        <FormSection>
          <FormField
            label="前置总增益 (Preamp)"
            htmlFor="sw-eq-preamp"
            hint="整体微调数字输出响度 (-12 ~ +6 dB)"
            full
          >
            <Slider
              id="sw-eq-preamp"
              label="前置总增益"
              min={-12}
              max={6}
              step={0.5}
              unit=" dB"
              withInput
              disabled={!draft.enabled}
              value={draft.preamp_db}
              onChange={(v) => updateField("preamp_db", v, false)}
              onCommit={(v) => updateField("preamp_db", v, true)}
            />
          </FormField>

          {BAND_META.map((band, idx) => (
            <FormField
              key={band.label}
              label={band.label}
              htmlFor={`sw-eq-band-${idx}`}
              hint={band.hint}
            >
              <Slider
                id={`sw-eq-band-${idx}`}
                label={band.label}
                min={-12}
                max={12}
                step={0.5}
                unit=" dB"
                withInput
                disabled={!draft.enabled}
                value={draft.bands_db[idx] ?? 0}
                onChange={(v) => updateBand(idx, v, false)}
                onCommit={(v) => updateBand(idx, v, true)}
              />
            </FormField>
          ))}
        </FormSection>
      </Panel>
    </>
  );
}
