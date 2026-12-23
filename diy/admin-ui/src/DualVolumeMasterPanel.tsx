import { AppWindow, RotateCcw, ShieldCheck, Sparkles, Speaker } from "lucide-react";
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
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import { repairPcAudioIpc, togglePreserveNativeFxIpc } from "./airSendHelpers";
import { bleHardwareApi } from "./bleHardwareApi";
import type {
  CalibrationReport,
  DiyRoutingConfig,
  LocalOutput,
  PcAudioState,
  RoutingMode,
  SoundbarStatus,
  StreamQualityMode,
  StreamQualityPresetInfo,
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
  qualityPresets: StreamQualityPresetInfo[];
  soundbar: SoundbarStatus | undefined;
  calibrating: boolean;
  metronomeActive: boolean;
  lastCalibration: CalibrationReport | null;
  onOutputSwitch: (val: string) => Promise<void>;
  onVolumeDrag: (pct: number) => void;
  onVolumeCommit: (pct: number) => Promise<void>;
  onSoundbarMuteChange: (muted: boolean) => Promise<void>;
  onPcVolumeDrag: (pct: number) => void;
  onPcVolumeCommit: (pct: number) => Promise<void>;
  onPcMuteChange: (muted: boolean) => Promise<void>;
  onSyncDelayDrag: (ms: number) => void;
  onSyncDelayCommit: (ms: number) => Promise<void>;
  onAutoCalibrate: () => Promise<void>;
  onToggleMetronome: (enabled: boolean) => Promise<void>;
  onQuickRoutingChange: (mode: RoutingMode) => Promise<void>;
  onApplyTuningPreset: (presetId: string) => Promise<void>;
  onSelectQuality: (q: StreamQualityMode) => Promise<void>;
  onNavigate: (tabId: string) => void;
}) {
  const notify = useNotify();
  const outputSelectorValue = !props.streaming
    ? "pc_only"
    : props.localOutput === "sync"
      ? "both"
      : "soundbar_only";

  const selectedAppsSummary =
    props.routing.selected_apps.map((a) => a.display_name).join("、") || "QQ 音乐";
  const hasVirtualEnhancer = props.pcAudio.topology_kind === "virtual_enhancer";

  return (
    <Panel
      title="双端同步出声、实时双音量与一键自动校准总控"
      description="自动识别本机有无 FxSound / Sonar 等虚拟调音软件并搭载跨进程退出防静音看门狗（退出软件或强杀进程 1ms 自动恢复电脑原声，绝不静音）。"
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void bleHardwareApi.switchScene("native_keep_input", props.streaming).then(
                (ov) =>
                  ov.ble_error
                    ? notify(`Wi-Fi 原生后处理已恢复；${ov.ble_error}`, "error")
                    : notify("已恢复回音壁原有内置音效与 9.1.4 环绕模式"),
                (err) => notify(errorText(err, "恢复回音壁原有模式失败"), "error"),
              );
            }}
          >
            <RotateCcw />
            恢复回音壁原有模式
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void repairPcAudioIpc().then(
                () => notify("已一键恢复电脑声卡与 FxSound 所有会话发声状态"),
                (err) => notify(errorText(err, "恢复本机音频失败"), "error"),
              );
            }}
          >
            <ShieldCheck />
            恢复本机声音
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!props.streaming || props.calibrating}
            disabledReason={!props.streaming ? "请先连接回音壁开始推流后再执行自动声学校准" : undefined}
            onClick={() => void props.onAutoCalibrate()}
          >
            <Sparkles />
            {props.calibrating ? "正在发射扫频自动校准…" : "一键自动声学校准"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => props.onNavigate("routing")}>
            <AppWindow />
            选软件与音质 ({props.routing.selected_apps.length})
          </Button>
          <Button size="sm" onClick={() => props.onNavigate("soundbar")}>
            <Speaker />
            分音箱控制与调音台
          </Button>
        </>
      }
    >
      {props.pcAudio.topology_summary && (
        <InlineAlert
          tone="info"
          title={props.pcAudio.topology_summary}
        >
          {hasVirtualEnhancer
            ? props.routing.preserve_native_fx
              ? "当前已开启「保留 FxSound / 系统原生音效直出」：不静音 FxSound，100% 保留您在 FxSound 内原有的全部调音设置。"
              : "当前处于「毫秒级延迟同步接管」：推流同步期间由本软件对齐双端延迟防回音；停止推流或退出本软件时，跨进程看门狗将在 1ms 内自动恢复 FxSound 原声；若想边推流边继续使用 FxSound 自身调音，请打开下方「保留 FxSound 原生音效直出」开关。"
            : "已自动识别为无虚拟调音软件的原生物理声卡直出模式，不会修改任何第三方应用混音器状态。"}
        </InlineAlert>
      )}

      <FormSection>
        <FormField
          label="谁来出声（支持电脑与回音壁精准同步播放）"
          htmlFor="dual-output-mode"
          hint={
            props.lastCalibration
              ? `最近校准：${props.lastCalibration.message}`
              : "切到「电脑 + 回音壁 同时播放」会自动启用本机延迟线对齐回音壁，消除双端先后回音"
          }
          full
        >
          <SegmentedControl
            label="谁来出声"
            value={outputSelectorValue}
            onValueChange={(val) => void props.onOutputSwitch(val)}
            options={[
              { value: "both", label: "电脑 + 回音壁 同时同步播放" },
              { value: "soundbar_only", label: "只让回音壁响（电脑静音）" },
              { value: "pc_only", label: "只让电脑响（停止推流）" },
            ]}
          />
        </FormField>

        <FormField
          label={`回音壁主音量（0–${props.volMax}%，拖动实时变音 + 20% 记忆保护）`}
          htmlFor="sb-home-vol"
          hint="RTSP SET_PARAMETER 与 8080 双链路实时同步驱动，重连绝不跳回 80%"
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
            onChange={props.onVolumeDrag}
            onCommit={(val) => void props.onVolumeCommit(val)}
          />
        </FormField>

        <FormField
          label="电脑本机音量（0–100% 拖动实时调节）"
          htmlFor="pc-home-vol"
          hint={
            props.pcAudio.muted
              ? "当前电脑已静音；切到「同时同步播放」或关闭下方静音即可双端同响"
              : `直接控制物理声卡（${props.pcAudio.endpoint_name ?? "本机音频"}）音量`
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
            onChange={props.onPcVolumeDrag}
            onCommit={(val) => void props.onPcVolumeCommit(val)}
          />
        </FormField>

        <FormField
          label="双端声音同步延迟补偿（0–2000 ms · 本机延后毫秒数）"
          htmlFor="home-sync-delay"
          hint="若感觉电脑比回音壁先响就往右调大（最高可延后 2000 ms），电脑比回音壁慢就往左调小；或点右上「一键自动声学校准」"
        >
          <Slider
            id="home-sync-delay"
            label="双端声音同步延迟补偿"
            min={0}
            max={2000}
            step={5}
            unit=" ms"
            withInput
            value={props.routing.sync_delay_ms}
            onChange={props.onSyncDelayDrag}
            onCommit={(val) => void props.onSyncDelayCommit(val)}
          />
        </FormField>

        <FormField
          label="同步对齐辅助与微调"
          htmlFor="home-sync-nudge"
          hint="开启「节拍测试音」后会发出清脆木鱼节拍，让两台音箱的哒哒声完全重合即精准同步"
        >
          <ButtonGroup label="同步微调与节拍器">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void props.onSyncDelayCommit(Math.max(0, props.routing.sync_delay_ms - 50))
              }
            >
              -50ms
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void props.onSyncDelayCommit(Math.max(0, props.routing.sync_delay_ms - 10))
              }
            >
              -10ms
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void props.onSyncDelayCommit(Math.min(2000, props.routing.sync_delay_ms + 10))
              }
            >
              +10ms
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void props.onSyncDelayCommit(Math.min(2000, props.routing.sync_delay_ms + 50))
              }
            >
              +50ms
            </Button>
            <Button
              size="sm"
              variant={props.metronomeActive ? "default" : "outline"}
              disabled={!props.streaming}
              onClick={() => void props.onToggleMetronome(!props.metronomeActive)}
            >
              {props.metronomeActive ? "停止节拍测试音" : "播放同步节拍音"}
            </Button>
          </ButtonGroup>
        </FormField>

        <FormField
          label="播放哪些软件的声音（实时热切换）"
          htmlFor="quick-routing-mode"
          hint={
            props.routing.mode === "selected_apps"
              ? `当前单独只播：${selectedAppsSummary}`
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
          label="一键调音模式（64 位实时母带 DSP · 双端同步生效）"
          htmlFor="quick-tuning-choice"
          hint="切换后电脑音箱与 TCL Q95K 回音壁同时立刻改变音色与低音下潜"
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
                ? [{ value: "custom", label: "自定义均衡与低音炮曲线（前往调音台微调）" }]
                : []),
            ]}
          />
        </FormField>

        <FormField
          label="无线推送音质 / 弱网抗卡顿档位（实时秒切）"
          htmlFor="quick-quality-choice"
          hint="默认 CD 级 16-bit 真无损；若 Wi-Fi 信号差可降档缩小 30%–65% 无线包体积防断流（不影响本机音质）"
        >
          <Choice
            label="无线推送音质档位"
            value={props.routing.stream_quality ?? "lossless"}
            onChange={(val) => void props.onSelectQuality(val as StreamQualityMode)}
            options={props.qualityPresets.map((p) => ({
              value: p.id,
              label: `${p.label}（${p.bitrate_hint}）`,
            }))}
          />
        </FormField>

        <FormField label="回音壁静音开关" htmlFor="home-sb-mute">
          <Switch
            id="home-sb-mute"
            checked={Boolean(props.soundbar?.muted)}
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

        <FormField
          label="保留 FxSound / 系统第三方调音软件原生直出"
          htmlFor="preserve-native-fx"
          hint="开启后本机音箱完全走 FxSound 原生直出（100% 保留 FxSound 内原有调音效果，不再接管本机延迟线）"
        >
          <Switch
            id="preserve-native-fx"
            checked={Boolean(props.routing.preserve_native_fx)}
            onCheckedChange={(val) => {
              void togglePreserveNativeFxIpc(props.routing, val).then(
                () =>
                  notify(
                    val
                      ? "已开启保留 FxSound 原生音效直出（本机不再静音 FxSound）"
                      : "已切换为毫秒级双端延迟同步对齐模式",
                  ),
                (err) => notify(errorText(err, "切换模式失败"), "error"),
              );
            }}
          />
        </FormField>
      </FormSection>
    </Panel>
  );
}
