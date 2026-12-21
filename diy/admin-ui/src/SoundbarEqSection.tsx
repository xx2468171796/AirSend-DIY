import { useEffect, useState } from "react";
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
import type {
  SoftwareEqConfig,
  SoundbarCommandPayload,
  SoundbarStatus,
  TuningPresetInfo,
} from "./types";

const BAND_META: readonly { label: string; hint: string }[] = [
  { label: "60 Hz 超重低音下潜", hint: "控制大鼓极低频冲击力与无线低音炮下潜深度" },
  { label: "230 Hz 中低频饱满度", hint: "控制大提琴、男声胸腔共鸣与整体温暖厚实度" },
  { label: "910 Hz 人声核心结像", hint: "控制歌手口型位置远近与主奏乐器密度" },
  { label: "3.6 kHz 乐器明亮度", hint: "控制吉他拨弦、钢琴泛音与齿音清晰度" },
  { label: "14 kHz 空气感超高频", hint: "控制空间通透感、镲片光泽与高频延展" },
];

export function SoundbarEqSection(props: {
  sb: SoundbarStatus | undefined;
  busy: boolean;
  softwareEq: SoftwareEqConfig;
  tuningPresets: TuningPresetInfo[];
  bassDraft: number;
  trebleDraft: number;
  balanceDraft: number;
  onBassChange: (val: number) => void;
  onTrebleChange: (val: number) => void;
  onBalanceChange: (val: number) => void;
  onSaveSoftwareEq: (next: SoftwareEqConfig) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
  onRunCmd: (cmd: SoundbarCommandPayload, toast?: string) => Promise<void>;
}) {
  const { sb, busy, softwareEq } = props;
  const [preampDraft, setPreampDraft] = useState(softwareEq.preamp_db);
  const [bandsDraft, setBandsDraft] = useState<[number, number, number, number, number]>(
    softwareEq.bands_db,
  );

  useEffect(() => {
    setPreampDraft(softwareEq.preamp_db);
    setBandsDraft(softwareEq.bands_db);
  }, [softwareEq.preamp_db, softwareEq.bands_db]);

  const commitBand = (idx: number, val: number) => {
    const nextBands = [...bandsDraft] as [number, number, number, number, number];
    nextBands[idx] = val;
    setBandsDraft(nextBands);
    void props.onSaveSoftwareEq({
      ...softwareEq,
      enabled: true,
      preset: "custom",
      preamp_db: preampDraft,
      bands_db: nextBands,
    });
  };

  const previewBand = (idx: number, val: number) => {
    const nextBands = [...bandsDraft] as [number, number, number, number, number];
    nextBands[idx] = val;
    setBandsDraft(nextBands);
  };

  return (
    <>
      <Panel
        title="8 大全能调音模式与 5 段实时数字均衡器 (44.1kHz Biquad DSP)"
        description="点击任意调音模式即可一键同步调整电脑端 5 段数字均衡曲线与 TCL Q95K 硬件低音炮/高音/环绕参数；拖动下方频段滑块可零延迟自定义音色。"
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
          <FormField label="一键声学调音模式" htmlFor="tuning-preset-tiles" full>
            <ChoiceTiles
              id="tuning-preset-tiles"
              label="一键声学调音模式"
              columns={4}
              value={softwareEq.preset === "custom" ? "hifi_music" : softwareEq.preset}
              onValueChange={(id) => void props.onApplyTuningPreset(id)}
              options={props.tuningPresets.map((p) => ({
                value: p.id,
                label: p.label,
                hint: p.description,
              }))}
            />
          </FormField>

          <FormField
            label="5 段实时数字均衡器总开关"
            htmlFor="sw-eq-enabled"
            hint="关闭后 PCM 音频帧 100% 比特级无损旁路直通"
          >
            <Switch
              id="sw-eq-enabled"
              checked={softwareEq.enabled}
              onCheckedChange={(enabled) =>
                void props.onSaveSoftwareEq({ ...softwareEq, enabled })
              }
            />
          </FormField>

          <FormField
            label="前置防破音增益 (Preamp)"
            htmlFor="sw-eq-preamp"
            hint="大幅提升低频时建议设为 -2 dB 防止大动态音乐数字削波失真"
          >
            <Slider
              id="sw-eq-preamp"
              label="前置防破音增益"
              min={-12}
              max={6}
              step={0.5}
              unit=" dB"
              withInput
              disabled={!softwareEq.enabled}
              value={preampDraft}
              onChange={setPreampDraft}
              onCommit={(val) =>
                void props.onSaveSoftwareEq({
                  ...softwareEq,
                  preset: "custom",
                  preamp_db: val,
                  bands_db: bandsDraft,
                })
              }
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
                disabled={!softwareEq.enabled}
                value={bandsDraft[idx] ?? 0}
                onChange={(v) => previewBand(idx, v)}
                onCommit={(v) => commitBand(idx, v)}
              />
            </FormField>
          ))}
        </FormSection>
      </Panel>

      <Panel
        title="TCL Q95K 功放内置硬件 DSP 独立精调"
        description="通过局域网 8080 StreamSDK 直接驱动回音壁机身物理低音炮、高音号角、声道平衡与 9.1.4 环绕后处理。"
      >
        <FormSection>
          <FormField
            label="硬件低音炮增益 (Bass)"
            htmlFor="sb-bass"
            hint="直接控制 Q95K 独立无线低音炮功放电平 (-10 ~ +10 dB)"
          >
            <Slider
              id="sb-bass"
              label="硬件低音炮增益"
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
            label="硬件高音增益 (Treble)"
            htmlFor="sb-treble"
            hint="直接控制 Q95K 高音单元增益 (-10 ~ +10 dB)"
          >
            <Slider
              id="sb-treble"
              label="硬件高音增益"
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
            hint="20% 等中小音量听歌时自动补偿人耳对超低频与高频的听感衰减"
          >
            <Switch
              id="sb-loudness"
              checked={Boolean(sb?.loudness)}
              disabled={!sb?.reachable || busy}
              onCheckedChange={(enabled) => void props.onRunCmd({ cmd: "set_loudness", enabled })}
            />
          </FormField>
          <FormField
            label="硬件均衡器总开关 (Hardware EQ)"
            htmlFor="sb-eq"
            hint="控制回音壁机身 DSP 高低音增益是否生效"
          >
            <Switch
              id="sb-eq"
              checked={Boolean(sb?.eq_enabled)}
              disabled={!sb?.reachable || busy}
              onCheckedChange={(enabled) => void props.onRunCmd({ cmd: "set_eq", enabled })}
            />
          </FormField>
          <FormField
            label="9.1.4 空间环绕声场后处理 (Postprocessing)"
            htmlFor="sb-postproc"
            hint="开启后激活天空声道与无线后环绕立体声场扩展"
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
    </>
  );
}
