import { useState } from "react";
import {
  FormField,
  FormSection,
  InlineAlert,
  Panel,
  SegmentedControl,
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import { SoundbarEqSection } from "./SoundbarEqSection";
import { cloudProfilesApi } from "./cloudProfilesApi";
import type {
  DiyRoutingConfig,
  PcAudioState,
  PcEqMode,
  SoftwareEqConfig,
  TuningPresetInfo,
} from "./types";

const DEFAULT_PC_EQ: SoftwareEqConfig = {
  enabled: true,
  preset: "reference",
  preamp_db: 0,
  bands_db: [0, 0, 0, 0, 0],
  bands_10_db: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass_db: 0,
  treble_db: 0,
  balance: 0,
  stereo_width: 100,
  loudness: false,
  subsonic_filter: false,
  dialog_clarity: 0,
  warmth: 0,
  night_drc: 0,
};

export function PcDacEqModePanel(props: {
  busy: boolean;
  pcAudio: PcAudioState;
  routing: DiyRoutingConfig;
  softwareEq: SoftwareEqConfig;
  tuningPresets: TuningPresetInfo[];
  onRoutingUpdated: (next: DiyRoutingConfig) => void;
  onSaveSoftwareEq: (next: SoftwareEqConfig) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
}) {
  const notify = useNotify();
  const [target, setTarget] = useState<"soundbar" | "pc_dac">("soundbar");
  const mode: PcEqMode = props.routing.pc_eq_mode ?? "bypass_pc";
  const pcEq = props.routing.pc_software_eq ?? DEFAULT_PC_EQ;
  const dacName = props.pcAudio.endpoint_name || "QCC3095-HIFI Audio (本机声卡)";

  const changeMode = async (nextMode: PcEqMode) => {
    try {
      const saved = await cloudProfilesApi.setPcEq({ pc_eq_mode: nextMode });
      props.onRoutingUpdated(saved);
      if (nextMode !== "independent_pc") setTarget("soundbar");
      notify(
        nextMode === "bypass_pc"
          ? `已设为「仅调回音壁」：${dacName} 保持 100% 纯净原音直出`
          : nextMode === "shared"
            ? `已设为「双端共享调音」：回音壁与 ${dacName} 共用同一套 EQ`
            : `已开启「${dacName} 独立专属 10 段调音」！可在下方单独切换调音目标`,
      );
    } catch (err) {
      notify(errorText(err, "切换电脑解码声卡调音模式失败"), "error");
    }
  };

  const editingPc = mode === "independent_pc" && target === "pc_dac";

  return (
    <>
      <Panel
        title={`电脑解码声卡（${dacName}）与回音壁调音分流`}
        description="针对本机 USB / 蓝牙高清解码声卡（如 QCC3095）与 TCL Q95K 回音壁声学特性完全不同的场景：可让电脑声卡保持纯净原音直出，或为电脑声卡开启独立专属的 10 段 0.1dB 母带均衡器。"
      >
        <FormSection>
          <FormField
            label={`电脑解码声卡（${dacName}）调音策略`}
            htmlFor="pc-eq-mode-seg"
            full
          >
            <SegmentedControl
              label="电脑解码声卡调音策略"
              value={mode}
              onValueChange={(v) => void changeMode(v as PcEqMode)}
              options={[
                { value: "bypass_pc", label: "电脑声卡原音直出（仅调回音壁 · 推荐）" },
                { value: "independent_pc", label: "电脑声卡 (QCC3095) 独立 10 段调音" },
                { value: "shared", label: "双端共用同一套调音" },
              ]}
            />
          </FormField>

          {mode === "independent_pc" && (
            <FormField label="下方均衡器当前正在调节的目标设备" htmlFor="eq-edit-target" full>
              <SegmentedControl
                label="当前正在调节的目标设备"
                value={target}
                onValueChange={(v) => setTarget(v as "soundbar" | "pc_dac")}
                options={[
                  { value: "soundbar", label: "正在调：TCL Q95K 无线回音壁曲线" },
                  { value: "pc_dac", label: `正在调：${dacName} 独立专属曲线` },
                ]}
              />
            </FormField>
          )}
        </FormSection>

        {editingPc && (
          <InlineAlert tone="info" title={`当前下方所有预设与 10 段滑块仅作用于电脑声卡「${dacName}」`}>
            修改此处的低音、人声清晰度与 10 段均衡完全不会影响客厅 TCL Q95K 回音壁的调音（在「电脑+回音壁同步播放」且未勾选保留 FxSound 直出时实时生效）。
          </InlineAlert>
        )}
      </Panel>

      <SoundbarEqSection
        busy={props.busy}
        softwareEq={editingPc ? pcEq : props.softwareEq}
        tuningPresets={props.tuningPresets}
        onSaveSoftwareEq={async (next) => {
          if (editingPc) {
            const saved = await cloudProfilesApi.setPcEq({ pc_software_eq: next });
            props.onRoutingUpdated(saved);
          } else {
            await props.onSaveSoftwareEq(next);
          }
        }}
        onApplyTuningPreset={async (presetId) => {
          if (editingPc) {
            const saved = await cloudProfilesApi.setPcEq({ preset: presetId });
            props.onRoutingUpdated(saved);
            notify(`已为 ${dacName} 套用「${presetId}」专属预设`);
          } else {
            await props.onApplyTuningPreset(presetId);
          }
        }}
      />
    </>
  );
}
