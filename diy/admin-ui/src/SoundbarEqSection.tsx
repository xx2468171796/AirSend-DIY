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
import { AiTuningMonitorPanel } from "./AiTuningMonitorPanel";
import type { SoftwareEqConfig, TuningPresetInfo } from "./types";

const BAND_10_META: readonly { label: string; hint: string }[] = [
  { label: "31 Hz 极低频下潜", hint: "电影极低频空气震颤与管风琴底韵（房间轰头时可拉低）" },
  { label: "62 Hz 低音炮重击", hint: "底鼓胸腔锤击感与无线低音炮核心力度" },
  { label: "125 Hz 低频饱满度 / 驻波区", hint: "客厅最常见的嗡嗡驻波频段；略减 -2~-3dB 可瞬间干净利落" },
  { label: "250 Hz 中低频温暖度", hint: "男声胸腔共鸣与大提琴醇厚度（过多会闷，过少会薄）" },
  { label: "500 Hz 乐器基音主体", hint: "钢琴、木吉他与人声中下盘厚度支撑" },
  { label: "1 kHz 人声核心结像", hint: "决定歌手站位靠前还是靠后、主旋律存在感" },
  { label: "2 kHz 唇齿吐字清晰度", hint: "人声咬字穿透力、电吉他与弦乐临场张力" },
  { label: "4 kHz 泛音明亮度", hint: "女声清亮感、钢琴击弦瞬态与细节轮廓" },
  { label: "8 kHz 齿音与镲片光泽", hint: "打击乐金属光泽感（若感觉刺耳齿音重可微降 -1.5dB）" },
  { label: "16 kHz 空气感超高频", hint: "母带级空间通透度与厅堂空气泛音延伸" },
];

function ensure10Bands(
  eq: SoftwareEqConfig,
): [number, number, number, number, number, number, number, number, number, number] {
  if (eq.bands_10_db && eq.bands_10_db.length === 10) {
    return [...eq.bands_10_db] as [
      number, number, number, number, number, number, number, number, number, number,
    ];
  }
  const b = eq.bands_db;
  return [b[0] * 0.9, b[0], (b[0] + b[1]) / 2, b[1], (b[1] + b[2]) / 2, b[2], (b[2] + b[3]) / 2, b[3], (b[3] + b[4]) / 2, b[4]];
}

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
      bands_10_db: ensure10Bands(draft),
      enabled: key === "enabled" ? Boolean(val) : true,
      preset: key === "enabled" ? draft.preset : "custom",
      [key]: val,
    };
    pushThrottled(next, force);
  };

  const updateBand10 = (idx: number, val: number, force = false) => {
    const b10 = ensure10Bands(draft);
    b10[idx] = Math.round(val * 10) / 10;
    const b5: [number, number, number, number, number] = [b10[1], b10[3], b10[5], b10[7], b10[9]];
    pushThrottled(
      {
        ...draft,
        enabled: true,
        preset: "custom",
        bands_10_db: b10,
        bands_db: b5,
      },
      force,
    );
  };

  const bands10 = ensure10Bands(draft);

  return (
    <>
      <AiTuningMonitorPanel softwareEq={draft} />

      <Panel
        title="8 大声学预设与专业精细声学塑形器（64-bit 母带 DSP · 电脑与回音壁同步生效）"
        description="除 8 套一键曲风模式外，新增人声对白清晰度、电子管温暖谐波、夜间智能动态稳音 (DRC) 与 28Hz 客厅防驻波轰头高通滤波。"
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
            hint="关闭后 PCM 100% 比特级无损旁路直通，方便一键 AB 盲听对比"
          >
            <Switch
              id="sw-eq-enabled"
              checked={draft.enabled}
              onCheckedChange={(enabled) => updateField("enabled", enabled, true)}
            />
          </FormField>

          <FormField
            label="28 Hz 防客厅驻波轰头超低频滤波 (Subsonic HPF)"
            htmlFor="sw-subsonic"
            hint="滤除 28Hz 以下房间浑浊驻波嗡嗡声，让 Q95K 无线低音炮鼓点更干净紧致"
          >
            <Switch
              id="sw-subsonic"
              checked={Boolean(draft.subsonic_filter)}
              disabled={!draft.enabled}
              onCheckedChange={(v) => updateField("subsonic_filter", v, true)}
            />
          </FormField>

          <FormField
            label="人声与电影对白清晰度增强 (Dialog Clarity)"
            htmlFor="sw-dialog-clarity"
            hint="聚焦提亮 2.35kHz 人声咬字泛音并微削 250Hz 鼻音浑浊感 (0–100%)"
          >
            <Slider
              id="sw-dialog-clarity"
              label="人声对白清晰度"
              min={0}
              max={100}
              step={5}
              unit="%"
              withInput
              disabled={!draft.enabled}
              value={draft.dialog_clarity ?? 0}
              onChange={(v) => updateField("dialog_clarity", v, false)}
              onCommit={(v) => updateField("dialog_clarity", v, true)}
            />
          </FormField>

          <FormField
            label="电子管偶次谐波温暖度 (Tube Warmth)"
            htmlFor="sw-warmth"
            hint="模拟胆机柔和偶次谐波微饱和，消除数码干冷毛刺感 (0–100%)"
          >
            <Slider
              id="sw-warmth"
              label="电子管温暖度"
              min={0}
              max={100}
              step={5}
              unit="%"
              withInput
              disabled={!draft.enabled}
              value={draft.warmth ?? 0}
              onChange={(v) => updateField("warmth", v, false)}
              onCommit={(v) => updateField("warmth", v, true)}
            />
          </FormField>

          <FormField
            label="智能稳音与夜间动态压缩 (Smart Night DRC)"
            htmlFor="sw-night-drc"
            hint="自动压平爆炸巨响并轻抬微弱人声，切歌或深夜看片不用频繁调音量 (0–100%)"
          >
            <Slider
              id="sw-night-drc"
              label="智能动态稳音"
              min={0}
              max={100}
              step={5}
              unit="%"
              withInput
              disabled={!draft.enabled}
              value={draft.night_drc ?? 0}
              onChange={(v) => updateField("night_drc", v, false)}
              onCommit={(v) => updateField("night_drc", v, true)}
            />
          </FormField>

          <FormField
            label="中小音量等响度动态补偿 (Loudness)"
            htmlFor="sw-eq-loudness"
            hint="在 15%–25% 日常音量下补偿人耳对极低频与超高频的敏感度"
          >
            <Switch
              id="sw-eq-loudness"
              checked={draft.loudness}
              disabled={!draft.enabled}
              onCheckedChange={(loudness) => updateField("loudness", loudness, true)}
            />
          </FormField>

          <FormField
            label="低音炮重击增益 (85 Hz Sub-Bass · 0.1dB 精度)"
            htmlFor="sw-bass-punch"
            hint="精细控制无线低音炮锤击力度 (-15 ~ +15 dB)"
          >
            <Slider
              id="sw-bass-punch"
              label="低音炮重击增益"
              min={-15}
              max={15}
              step={0.1}
              unit=" dB"
              withInput
              disabled={!draft.enabled}
              value={draft.bass_db}
              onChange={(v) => updateField("bass_db", v, false)}
              onCommit={(v) => updateField("bass_db", v, true)}
            />
          </FormField>

          <FormField
            label="高音清脆空气增益 (6.5 kHz Air · 0.1dB 精度)"
            htmlFor="sw-treble-shelf"
            hint="精细控制高频泛音光泽度与空间解析力 (-15 ~ +15 dB)"
          >
            <Slider
              id="sw-treble-shelf"
              label="高音清脆通透增益"
              min={-15}
              max={15}
              step={0.1}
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
            hint="100% 为原始声场；135%–160% 可显著拓宽回音壁环绕包围感"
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
            label="左右声道平衡 (Balance · 0.1dB 精度)"
            htmlFor="sw-balance"
            hint="0 为居中对称，负值偏左，正值偏右"
          >
            <Slider
              id="sw-balance"
              label="左右声道平衡"
              min={-10}
              max={10}
              step={0.1}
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
        title="10 段母带级 0.1 dB 精细参量均衡器 (ISO 10-Band Octave EQ)"
        description="覆盖 31Hz 极低频至 16kHz 超高频全频谱，支持 0.1 dB 级精细微调（也可让 AI 通过 127.0.0.1:18960/api/tuning 自动拟合房间曲线）。"
      >
        <FormSection>
          <FormField
            label="前置总增益 (Preamp · -15 ~ +9 dB · 0.1dB 精度)"
            htmlFor="sw-eq-preamp"
            hint="大幅提升多段低频时建议适当拉低 -1.5 ~ -3.0 dB 保留纯净动态余量"
            full
          >
            <Slider
              id="sw-eq-preamp"
              label="前置总增益"
              min={-15}
              max={9}
              step={0.1}
              unit=" dB"
              withInput
              disabled={!draft.enabled}
              value={draft.preamp_db}
              onChange={(v) => updateField("preamp_db", v, false)}
              onCommit={(v) => updateField("preamp_db", v, true)}
            />
          </FormField>

          {BAND_10_META.map((band, idx) => (
            <FormField
              key={band.label}
              label={band.label}
              htmlFor={`sw-eq10-band-${idx}`}
              hint={band.hint}
            >
              <Slider
                id={`sw-eq10-band-${idx}`}
                label={band.label}
                min={-15}
                max={15}
                step={0.1}
                unit=" dB"
                withInput
                disabled={!draft.enabled}
                value={bands10[idx] ?? 0}
                onChange={(v) => updateBand10(idx, v, false)}
                onCommit={(v) => updateBand10(idx, v, true)}
              />
            </FormField>
          ))}
        </FormSection>
      </Panel>
    </>
  );
}
