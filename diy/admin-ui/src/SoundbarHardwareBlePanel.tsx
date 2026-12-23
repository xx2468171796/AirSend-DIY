import { useCallback, useEffect, useState } from "react";
import { Laptop, RefreshCw, RotateCcw, Sparkles, Tv } from "lucide-react";
import {
  Button,
  ButtonGroup,
  DescriptionList,
  FormField,
  FormSection,
  InlineAlert,
  Panel,
  SegmentedControl,
  Slider,
  StatusBadge,
  Switch,
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import {
  INPUT_LABELS,
  SOUND_MODE_LABELS,
  bleHardwareApi,
  type BleChannelTrims,
  type TakeoverOverview,
  type TakeoverSceneMode,
} from "./bleHardwareApi";

const HW_CHANNEL_SPECS: Array<{ key: keyof BleChannelTrims; label: string; hint: string }> = [
  { key: "front", label: "前方主声道功放 (Front)", hint: "回音壁主机左/右前物理扬声器增益 (-5~+5)" },
  { key: "center", label: "正中置对白功放 (Center)", hint: "看电视电影时直接增强演员人声对白清晰度" },
  { key: "subwoofer", label: "无线低音炮硬件功放 (Subwoofer)", hint: "5.8GHz 无线低音炮机身硬件级电平 (-5~+5)" },
  { key: "rear", label: "无线后置环绕硬件功放 (Rear)", hint: "耳后两只无线后环绕物理功放增益（原厂默认 +4 易过吵，建议 0~+2）" },
  { key: "front_top", label: "前天空反射声道 (Front Top)", hint: "杜比全景声前上方天空反射喇叭硬件增益" },
  { key: "height", label: "后天空反射声道 (Rear Height)", hint: "无线后环绕顶部天空反射喇叭硬件增益" },
  { key: "side", label: "侧环绕声道 (Side)", hint: "主机两侧向墙面反射的侧环绕喇叭增益" },
  { key: "wide", label: "宽声场反射道 (Wide)", hint: "扩展客厅横向声场宽度的波束喇叭增益" },
];

export function SoundbarHardwareBlePanel(props: {
  streaming: boolean;
  onAfterSceneChange?: () => Promise<void>;
}) {
  const notify = useNotify();
  const [ov, setOv] = useState<TakeoverOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [chDraft, setChDraft] = useState<BleChannelTrims>({
    front: 0,
    center: 0,
    subwoofer: 0,
    rear: 0,
    side: 0,
    wide: 0,
    front_top: 0,
    height: 0,
    surround_state: 0,
  });
  const [toneDraft, setToneDraft] = useState(0);

  const loadState = useCallback(async (refreshBle: boolean) => {
    setBusy(true);
    try {
      const next = await bleHardwareApi.getOverview(refreshBle);
      setOv(next);
      if (next.ble) {
        setChDraft(next.ble.channels);
        setToneDraft(next.ble.tone_level);
      }
    } catch (err) {
      notify(errorText(err, "读取双场景与蓝牙 BLE 硬件状态失败"), "error");
    } finally {
      setBusy(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadState(true);
    let cleanup: (() => void) | undefined;
    void bleHardwareApi.subscribe(() => void loadState(false)).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, [loadState]);

  const applyOverview = (next: TakeoverOverview, toast?: string) => {
    setOv(next);
    if (next.ble) {
      setChDraft(next.ble.channels);
      setToneDraft(next.ble.tone_level);
    }
    if (next.ble_error) {
      notify(`Wi-Fi 后处理已同步，但${next.ble_error}`, "error");
    } else if (toast) {
      notify(toast);
    }
  };

  const handleScene = async (scene: TakeoverSceneMode) => {
    setBusy(true);
    try {
      const next = await bleHardwareApi.switchScene(scene, props.streaming);
      const msgMap: Record<TakeoverSceneMode, string> = {
        pc_takeover: "已进入电脑母带纯净接管：已备份原状态并绕过回音壁内置音效染色",
        native_keep_input: "已恢复回音壁原有内置音效与 9.1.4 环绕模式（保持当前连接不断流）",
        tv_native: "已释放回音壁归还给电视：已停止电脑推流、切回电视 eARC 并完整恢复原有音效",
        factory_reset: "已一键重置回音壁为原厂默认影院全景音效与标准 9.1.4 声道参数",
      };
      applyOverview(next, msgMap[scene]);
      if (props.onAfterSceneChange) await props.onAfterSceneChange();
    } catch (err) {
      notify(errorText(err, "切换回音壁模式失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const sendHw = async (patch: Record<string, unknown>, toast?: string) => {
    setBusy(true);
    try {
      const next = await bleHardwareApi.sendHardwareCmd(patch);
      applyOverview(next, toast);
    } catch (err) {
      notify(errorText(err, "蓝牙 BLE 下发硬件指令失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const savePolicy = async (patch: Record<string, unknown>) => {
    if (!ov) return;
    try {
      const store = await bleHardwareApi.updatePolicy(patch);
      setOv({ ...ov, store });
    } catch (err) {
      notify(errorText(err, "保存接管策略失败"), "error");
    }
  };

  const store = ov?.store;
  const ble = ov?.ble;
  const snap = store?.tv_snapshot;

  return (
    <>
      <Panel
        title="电脑全权接管 ↔ 电视 eARC 原生态归还（双场景自动快照）"
        description="电脑推流时自动绕过回音壁内置后处理、切入 Standard 纯净直通并抚平后环绕硬件过载；停止推流或退出软件时 1 秒自动归还电视音量、影院音效与 HDMI eARC 输入源。"
        actions={
          <ButtonGroup label="双场景接管与BLE刷新操作">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadState(true)}>
              <RefreshCw />
              读取 BLE 芯片
            </Button>
            <Button
              size="sm"
              variant={store?.takeover_active ? "default" : "outline"}
              disabled={busy}
              onClick={() => void handleScene("pc_takeover")}
            >
              <Laptop />
              电脑纯净接管
            </Button>
            <Button
              size="sm"
              variant={!store?.takeover_active ? "default" : "outline"}
              disabled={busy}
              onClick={() => void handleScene("native_keep_input")}
            >
              <Sparkles />
              恢复原有内置模式
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleScene("tv_native")}
            >
              <Tv />
              归还给电视
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleScene("factory_reset")}
            >
              <RotateCcw />
              重置原厂默认
            </Button>
          </ButtonGroup>
        }
      >
        {ov?.ble_error && (
          <InlineAlert tone="warning" title="蓝牙 BLE 主控瞬时连接提示">
            {ov.ble_error}（Wi-Fi 8080 音量与网络后处理绕过仍正常生效；若手机打开了 TCL Home App，划掉手机后台即可释放 BLE 通道）。
          </InlineAlert>
        )}

        <DescriptionList
          columns={3}
          items={[
            {
              label: "当前控制权归属",
              value: store?.takeover_active ? (
                <StatusBadge tone="success">电脑纯净接管中（已绕过内置染色）</StatusBadge>
              ) : (
                <StatusBadge tone="info">电视 / 原生模式（已归还回音壁）</StatusBadge>
              ),
            },
            {
              label: "蓝牙 BLE 主控链路",
              value: ble?.reachable ? (
                <StatusBadge tone="success">{`${ble.ble_name || "TCL Q95K"} · 按需瞬连不锁手机`}</StatusBadge>
              ) : (
                <StatusBadge tone="neutral">{store?.ble_name || "待扫描连接"}</StatusBadge>
              ),
            },
            {
              label: "回音壁当前物理音源",
              value: ble?.input_label ?? (props.streaming ? "电脑 Wi-Fi (AirPlay)" : "—"),
            },
            {
              label: "回音壁当前硬件音效",
              value: ble?.sound_mode_label ?? "—",
            },
            {
              label: "已备份的电视原生态快照",
              value: snap
                ? `${INPUT_LABELS[snap.ble_input_code] ?? "电视 eARC"} · ${SOUND_MODE_LABELS[snap.ble_sound_mode] ?? "影院"} · 电视音量 ${snap.wifi_volume}% · 后环绕 ${snap.ble_channels.rear >= 0 ? `+${snap.ble_channels.rear}` : snap.ble_channels.rear}`
                : "首次接管时自动备份",
            },
            {
              label: "主控芯片固件版本",
              value: ble?.firmware_info || "DSP / HDMI / WL / MCU",
            },
          ]}
        />

        <FormSection>
          <FormField
            label="电脑推流自动绕过内置系统，停止/退出自动归还电视"
            htmlFor="tk-auto-bypass"
            hint="开启后：点推流自动备份电视状态并切纯净直通，停流或关软件自动恢复电视原本音效与音量"
          >
            <Switch
              id="tk-auto-bypass"
              checked={store?.auto_takeover_bypass ?? true}
              onCheckedChange={(v) => void savePolicy({ auto_takeover_bypass: v })}
            />
          </FormField>
          <FormField
            label="电脑接管时将硬件 9.1.4 声道平直归零"
            htmlFor="tk-flatten-hw"
            hint="消除回音壁机身内残留的后环绕 +4 / 天空 +4 硬件过推，完全由电脑精细混音台掌控"
          >
            <Switch
              id="tk-flatten-hw"
              checked={store?.flatten_hw_channels_on_pc ?? true}
              onCheckedChange={(v) => void savePolicy({ flatten_hw_channels_on_pc: v })}
            />
          </FormField>
          <FormField
            label="停止电脑推流时自动切回电视输入源"
            htmlFor="tk-return-tv"
            hint="关闭电脑推流后自动发送 BLE 指令将回音壁切回下方设定的电视输入口（如 HDMI eARC）"
          >
            <Switch
              id="tk-return-tv"
              checked={store?.return_to_tv_on_stop ?? true}
              onCheckedChange={(v) => void savePolicy({ return_to_tv_on_stop: v })}
            />
          </FormField>
        </FormSection>
      </Panel>

      <Panel
        title="电视观影 / 机身硬件蓝牙 BLE 直控台（不推流看电视时同样实时可调）"
        description="通过电脑自带蓝牙 BLE 直接读写 TCL Q95K 主控芯片寄存器。在「电视/原生模式」下修改的音效与硬件声道会自动更新为你的电视专属记忆。"
      >
        <FormSection>
          <FormField label="物理输入源直接切换" htmlFor="ble-input-src" full>
            <SegmentedControl
              label="物理输入源直接切换"
              disabled={busy}
              value={String(ble?.input_code ?? store?.preferred_tv_input ?? 1)}
              onValueChange={(v) =>
                void sendHw({ input: Number(v) }, `回音壁物理输入源已切换至 ${INPUT_LABELS[Number(v)] ?? v}`)
              }
              options={[
                { value: "1", label: "电视 HDMI eARC" },
                { value: "6", label: "HDMI IN 1" },
                { value: "7", label: "HDMI IN 2" },
                { value: "2", label: "光纤 Optical" },
                { value: "5", label: "蓝牙音频" },
                { value: "4", label: "USB" },
                { value: "8", label: "电脑 Wi-Fi" },
              ]}
            />
          </FormField>

          <FormField label="机身硬件音效模式 (电视声音实时生效)" htmlFor="ble-sound-mode" full>
            <SegmentedControl
              label="机身硬件音效模式"
              disabled={busy}
              value={String(ble?.sound_mode_code ?? 0)}
              onValueChange={(v) =>
                void sendHw(
                  { sound_mode: Number(v) },
                  `回音壁硬件音效已切换为「${SOUND_MODE_LABELS[Number(v)] ?? v}」`,
                )
              }
              options={[
                { value: "0", label: "标准直通 (纯净)" },
                { value: "3", label: "影院全景 (电视推荐)" },
                { value: "2", label: "原厂音乐" },
                { value: "1", label: "清晰人声" },
                { value: "4", label: "游戏竞技" },
                { value: "5", label: "体育现场" },
                { value: "6", label: "自定义声场" },
              ]}
            />
          </FormField>

          <FormField label="硬件环绕上混档位 (Illusonic 芯片)" htmlFor="ble-sur-state">
            <SegmentedControl
              label="硬件环绕上混档位"
              disabled={busy}
              value={String(chDraft.surround_state)}
              onValueChange={(v) => {
                const num = Number(v);
                setChDraft((p) => ({ ...p, surround_state: num }));
                void sendHw({ channels: { surround_state: num } }, "已更新硬件环绕上混档位");
              }}
              options={[
                { value: "0", label: "纯净关闭 (0)" },
                { value: "1", label: "标准环绕 (1)" },
                { value: "2", label: "增强全景 (2)" },
              ]}
            />
          </FormField>

          <FormField label="机身硬件低音增减 (-5 ~ +5)" htmlFor="ble-tone-lvl">
            <Slider
              id="ble-tone-lvl"
              label="机身硬件低音档位"
              min={-5}
              max={5}
              step={1}
              unit="档"
              withInput
              value={toneDraft}
              onChange={setToneDraft}
              onCommit={(v) => void sendHw({ tone_level: v })}
            />
          </FormField>

          <FormField label="机身硬件夜间稳音模式" htmlFor="ble-night">
            <Switch
              id="ble-night"
              checked={ble?.night_mode ?? false}
              disabled={busy}
              onCheckedChange={(v) => void sendHw({ night_mode: v })}
            />
          </FormField>

          <FormField label="机身硬件对白人声增强" htmlFor="ble-voice">
            <Switch
              id="ble-voice"
              checked={ble?.voice_enhance ?? false}
              disabled={busy}
              onCheckedChange={(v) => void sendHw({ voice_enhance: v })}
            />
          </FormField>

          {HW_CHANNEL_SPECS.map((item) => (
            <FormField key={item.key} label={item.label} htmlFor={`ble-ch-${item.key}`} hint={item.hint}>
              <Slider
                id={`ble-ch-${item.key}`}
                label={item.label}
                min={-5}
                max={5}
                step={1}
                unit="dB"
                withInput
                value={chDraft[item.key]}
                onChange={(v) => setChDraft((prev) => ({ ...prev, [item.key]: v }))}
                onCommit={(v) => void sendHw({ channels: { [item.key]: v } })}
              />
            </FormField>
          ))}
        </FormSection>
      </Panel>
    </>
  );
}
