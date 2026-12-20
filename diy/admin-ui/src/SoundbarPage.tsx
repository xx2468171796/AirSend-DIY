// 本页用 T08 设置 / 表单页（PAGE-TEMPLATES.md §T08）
import { useEffect, useState } from "react";
import {
  Activity,
  Monitor,
  Play,
  Power,
  RefreshCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
} from "lucide-react";
import {
  Button,
  ButtonGroup,
  CopyableValue,
  DescriptionList,
  FormField,
  FormSection,
  InlineAlert,
  Input,
  InputGroup,
  LiveStatus,
  PageHeader,
  Panel,
  SegmentedControl,
  SideNavLayout,
  Slider,
  StatusBadge,
  Switch,
  errorText,
  isComposingEvent,
  useNotify,
  type Freshness,
} from "@ankotti/admin-ui";
import { SoundbarEqSection, type SceneId } from "./SoundbarEqSection";
import type { SoundbarCommandPayload, SoundbarStatus } from "./types";

export interface SoundbarPageProps {
  status: SoundbarStatus | undefined;
  liveState: Freshness;
  liveTime: number | null;
  onRefresh: (ip?: string) => Promise<void>;
  onCommand: (cmd: SoundbarCommandPayload) => Promise<SoundbarStatus>;
}

export function SoundbarPage(props: SoundbarPageProps) {
  const notify = useNotify();
  const sb = props.status;

  const [ipDraft, setIpDraft] = useState(sb?.ip ?? "192.168.5.109");
  const [volDraft, setVolDraft] = useState(sb?.volume ?? 28);
  const [maxVolDraft, setMaxVolDraft] = useState(sb?.max_volume ?? 75);
  const [bassDraft, setBassDraft] = useState(sb?.bass ?? 0);
  const [trebleDraft, setTrebleDraft] = useState(sb?.treble ?? 0);
  const [balanceDraft, setBalanceDraft] = useState(sb?.balance ?? 0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sb) return;
    setIpDraft(sb.ip);
    setVolDraft(sb.volume);
    setMaxVolDraft(sb.max_volume);
    setBassDraft(sb.bass);
    setTrebleDraft(sb.treble);
    setBalanceDraft(sb.balance);
  }, [sb?.ip, sb?.volume, sb?.max_volume, sb?.bass, sb?.treble, sb?.balance]);

  const runCmd = async (cmd: SoundbarCommandPayload, toast?: string) => {
    setBusy(true);
    try {
      await props.onCommand(cmd);
      if (toast) notify(toast);
    } catch (err) {
      notify(errorText(err, "下发回音壁控制指令失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const applyScene = async (scene: SceneId) => {
    if (scene === "custom") return;
    setBusy(true);
    try {
      if (scene === "reference") {
        await props.onCommand({ cmd: "set_bass", bass: 0 });
        await props.onCommand({ cmd: "set_treble", treble: 0 });
        await props.onCommand({ cmd: "set_loudness", enabled: false });
        notify("已切换至「标准原声」声学场景");
      } else if (scene === "music") {
        await props.onCommand({ cmd: "set_bass", bass: 2.0 });
        await props.onCommand({ cmd: "set_treble", treble: 1.5 });
        await props.onCommand({ cmd: "set_loudness", enabled: true });
        await props.onCommand({ cmd: "set_eq", enabled: true });
        notify("已切换至「音乐 Hi-Fi」声学场景");
      } else if (scene === "cinema") {
        await props.onCommand({ cmd: "set_bass", bass: 5.0 });
        await props.onCommand({ cmd: "set_treble", treble: 3.0 });
        await props.onCommand({ cmd: "set_loudness", enabled: true });
        await props.onCommand({ cmd: "set_postprocessing", enabled: true });
        notify("已切换至「影院澎湃」声学场景");
      } else if (scene === "night") {
        await props.onCommand({ cmd: "set_bass", bass: -4.0 });
        await props.onCommand({ cmd: "set_treble", treble: 0 });
        await props.onCommand({ cmd: "set_loudness", enabled: true });
        await props.onCommand({ cmd: "set_max_volume", max_volume: 45 });
        notify("已切换至「夜间轻音」防扰邻模式（低音收敛、上限锁 45）");
      }
    } catch (err) {
      notify(errorText(err, "切换声学场景失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const switchTargetIp = async () => {
    const trimmed = ipDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await props.onRefresh(trimmed);
      notify(`已连接回音壁控制地址 ${trimmed}:8080`);
    } catch (err) {
      notify(errorText(err, "连接指定回音壁 IP 失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const isOnline = sb?.reachable && sb.power === "online";
  const brightnessValue = String(
    sb?.display_brightness === 0
      ? 0
      : (sb?.display_brightness ?? 100) <= 35
        ? 25
        : (sb?.display_brightness ?? 100) <= 75
          ? 50
          : 100,
  );

  return (
    <>
      <PageHeader
        title="回音壁硬件直控"
        description="通过局域网 StreamUnlimited StreamSDK (HTTP 8080) 毫秒级直控 TCL Q95K 物理功放：无需找遥控器即可在电脑端开关机唤醒、调节前面板 LED 物理音量、低音炮增益与屏显亮度。"
        actions={
          <>
            <LiveStatus state={props.liveState} dataTime={props.liveTime} />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void props.onRefresh()}>
              <RefreshCw />
              刷新状态
            </Button>
            <Button
              size="sm"
              variant={isOnline ? "outline" : "default"}
              disabled={busy || !sb?.reachable}
              disabledReason={!sb?.reachable ? "当前未能连通回音壁 8080 控制端口" : undefined}
              onClick={() =>
                void runCmd(
                  { cmd: "set_power", online: !isOnline },
                  isOnline ? "回音壁已进入网络待机休眠" : "已唤醒回音壁功放并开启安全音量保护",
                )
              }
            >
              <Power />
              {isOnline ? "进入网络待机" : "唤醒回音壁开机"}
            </Button>
          </>
        }
      />

      <SideNavLayout
        label="回音壁硬件控制分节"
        sections={[
          {
            id: "power",
            label: "设备状态与电源",
            icon: <Activity />,
            content: (
              <Panel
                title="硬件在线状态与目标地址"
                description="开始无线推流前，AirSend-DIY 会自动检测回音壁是否处于网络待机并自动唤醒功放。"
              >
                {sb && !sb.reachable && (
                  <InlineAlert
                    tone="warning"
                    title={`暂未连通回音壁控制接口 (${sb.ip}:8080)`}
                    action={
                      <Button size="sm" variant="outline" onClick={() => void switchTargetIp()}>
                        重试连接
                      </Button>
                    }
                  >
                    请确认电脑与 TCL Q95K 处于同一局域网，或在下方输入正确的回音壁 IP 地址。
                  </InlineAlert>
                )}
                <DescriptionList
                  columns={3}
                  items={[
                    { label: "回音壁型号", value: sb?.model ?? "—" },
                    {
                      label: "控制接口",
                      value: sb ? (
                        <CopyableValue variant="inline" value={`${sb.ip}:8080`} label="回音壁控制端口地址" />
                      ) : (
                        "—"
                      ),
                    },
                    {
                      label: "功放电源状态",
                      value: !sb?.reachable ? (
                        <StatusBadge tone="danger">离线不可达</StatusBadge>
                      ) : isOnline ? (
                        <StatusBadge tone="success">功放已唤醒 (Online)</StatusBadge>
                      ) : (
                        <StatusBadge tone="warning">网络待机 (Standby)</StatusBadge>
                      ),
                    },
                    {
                      label: "前面板物理音量",
                      value: sb?.reachable
                        ? `${sb.volume} / ${sb.max_volume}${sb.muted ? "（静音中）" : ""}`
                        : "—",
                    },
                    {
                      label: "高低音增益",
                      value: sb?.reachable
                        ? `低音 ${sb.bass >= 0 ? `+${sb.bass}` : sb.bass} dB · 高音 ${sb.treble >= 0 ? `+${sb.treble}` : sb.treble} dB`
                        : "—",
                    },
                    {
                      label: "前面板 LED 屏显",
                      value: sb?.reachable ? `亮度 ${brightnessValue}%` : "—",
                    },
                  ]}
                />
              </Panel>
            ),
          },
          {
            id: "volume",
            label: "物理音量与防炸音",
            icon: <Volume2 />,
            content: (
              <Panel
                title="物理主音量与上限保护"
                description="与回音壁前面板 LED 数字 0–100 实时双向同步；设置最大音量保护上限可防止手机或软件误触滑块造成突然炸音。"
                actions={
                  <ButtonGroup label="音量微调与传输控制">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !sb?.reachable}
                      onClick={() => void runCmd({ cmd: "step_volume", delta: -2 })}
                    >
                      音量 -2
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !sb?.reachable}
                      onClick={() => void runCmd({ cmd: "step_volume", delta: 2 })}
                    >
                      音量 +2
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !sb?.reachable}
                      onClick={() => void runCmd({ cmd: "media_transport", action: "previous" })}
                    >
                      <SkipBack />
                      上一曲
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !sb?.reachable}
                      onClick={() => void runCmd({ cmd: "media_transport", action: "playPause" })}
                    >
                      <Play />
                      播放 / 暂停
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !sb?.reachable}
                      onClick={() => void runCmd({ cmd: "media_transport", action: "next" })}
                    >
                      <SkipForward />
                      下一曲
                    </Button>
                  </ButtonGroup>
                }
              >
                <FormSection>
                  <FormField
                    label="回音壁物理主音量 (0–100)"
                    htmlFor="sb-master-vol"
                    hint="对应回音壁前面板 LED 显示的真实音量格数，日常近场听歌建议 20–35"
                  >
                    <Slider
                      id="sb-master-vol"
                      label="回音壁物理主音量"
                      min={0}
                      max={maxVolDraft}
                      step={1}
                      unit="%"
                      withInput
                      disabled={!sb?.reachable}
                      value={volDraft}
                      onChange={setVolDraft}
                      onCommit={(v) => void runCmd({ cmd: "set_volume", volume: v })}
                    />
                  </FormField>
                  <FormField
                    label="防炸音最大音量保护上限"
                    htmlFor="sb-max-vol"
                    hint="硬件级锁死 player:maxVolume，任何 AirPlay 设备都无法超过该物理上限"
                  >
                    <Slider
                      id="sb-max-vol"
                      label="防炸音最大音量保护上限"
                      min={20}
                      max={100}
                      step={5}
                      unit="%"
                      withInput
                      disabled={!sb?.reachable}
                      value={maxVolDraft}
                      onChange={setMaxVolDraft}
                      onCommit={(v) =>
                        void runCmd(
                          { cmd: "set_max_volume", max_volume: v },
                          `已将回音壁硬件最大音量上限设为 ${v}`,
                        )
                      }
                    />
                  </FormField>
                  <FormField
                    label="功放硬件静音"
                    htmlFor="sb-mute-switch"
                    hint="直接静音回音壁功放输出，不断开当前无线推流会话"
                  >
                    <Switch
                      id="sb-mute-switch"
                      checked={Boolean(sb?.muted)}
                      disabled={!sb?.reachable || busy}
                      onCheckedChange={(muted) =>
                        void runCmd(
                          { cmd: "set_mute", muted },
                          muted ? "回音壁已硬件静音" : "回音壁已取消静音",
                        )
                      }
                    />
                  </FormField>
                </FormSection>
              </Panel>
            ),
          },
          {
            id: "eq",
            label: "声学场景与均衡",
            icon: <SlidersHorizontal />,
            content: (
              <SoundbarEqSection
                sb={sb}
                busy={busy}
                bassDraft={bassDraft}
                trebleDraft={trebleDraft}
                balanceDraft={balanceDraft}
                onBassChange={setBassDraft}
                onTrebleChange={setTrebleDraft}
                onBalanceChange={setBalanceDraft}
                onApplyScene={applyScene}
                onRunCmd={runCmd}
              />
            ),
          },
          {
            id: "display",
            label: "前面板屏显与地址",
            icon: <Monitor />,
            content: (
              <Panel
                title="前面板 LED 显示屏与局域网控制地址"
                description="关灯看电影或听音乐时可一键调暗或关闭回音壁前面板 LED 字符屏。"
              >
                <FormSection>
                  <FormField
                    label="前面板 LED 屏幕亮度"
                    htmlFor="sb-led-brightness"
                    hint="即时调节回音壁机身正面的点阵显示屏亮度"
                  >
                    <SegmentedControl
                      label="前面板 LED 屏幕亮度"
                      disabled={!sb?.reachable || busy}
                      value={brightnessValue}
                      onValueChange={(v) =>
                        void runCmd(
                          { cmd: "set_display_brightness", brightness: Number(v) },
                          `前面板 LED 亮度已设为 ${v}%`,
                        )
                      }
                      options={[
                        { value: "0", label: "熄屏 (0%)" },
                        { value: "25", label: "微亮 (25%)" },
                        { value: "50", label: "柔和 (50%)" },
                        { value: "100", label: "明亮 (100%)" },
                      ]}
                    />
                  </FormField>
                  <FormField
                    label="待机时保留状态显示"
                    htmlFor="sb-standby-screen"
                    hint="控制回音壁进入网络待机后是否显示待机指示"
                  >
                    <Switch
                      id="sb-standby-screen"
                      checked={Boolean(sb?.standby_display)}
                      disabled={!sb?.reachable || busy}
                      onCheckedChange={(enabled) =>
                        void runCmd({ cmd: "set_standby_display", enabled })
                      }
                    />
                  </FormField>
                  <FormField
                    label="回音壁局域网 IP 地址"
                    htmlFor="sb-target-ip"
                    hint="默认自动跟随最近一次推流的回音壁 IP（如 192.168.5.109）"
                    full
                  >
                    <InputGroup
                      end={
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void switchTargetIp()}>
                          切换并读取
                        </Button>
                      }
                    >
                      <Input
                        id="sb-target-ip"
                        value={ipDraft}
                        placeholder="192.168.5.109"
                        onChange={(e) => setIpDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (isComposingEvent(e)) return;
                          if (e.key === "Enter") void switchTargetIp();
                        }}
                      />
                    </InputGroup>
                  </FormField>
                </FormSection>
              </Panel>
            ),
          },
        ]}
      />
    </>
  );
}
