import { useEffect, useState } from "react";
import { Power, RefreshCw, Volume2, VolumeX } from "lucide-react";
import {
  Button,
  FormField,
  FormSection,
  IconButton,
  InlineAlert,
  Panel,
  SegmentedControl,
  Slider,
  StatusBadge,
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import type { SoundbarCommandPayload, SoundbarStatus } from "./types";

type SceneKey = "reference" | "music" | "cinema" | "night";

function currentScene(sb: SoundbarStatus): SceneKey {
  if (sb.bass === 0 && sb.treble === 0 && !sb.loudness) return "reference";
  if (sb.bass >= 4) return "cinema";
  if (sb.bass <= -2) return "night";
  return "music";
}

export function SoundbarRemoteCard(props: {
  soundbar: SoundbarStatus | undefined;
  fallbackVolumePct: number;
  onFallbackPreview: (pct: number) => void;
  onFallbackCommit: (pct: number) => Promise<void>;
  onRefresh: () => Promise<SoundbarStatus>;
  onCommand: (cmd: SoundbarCommandPayload) => Promise<SoundbarStatus>;
}) {
  const notify = useNotify();
  const sb = props.soundbar;
  const reachable = Boolean(sb?.reachable);
  const online = reachable && sb?.power === "online";
  // 业主习惯：回音壁平时最多开到 60，默认 25
  const volMax = Math.min(60, sb?.max_volume ?? 60);

  const [volDraft, setVolDraft] = useState(sb?.volume ?? 20);
  const [bassDraft, setBassDraft] = useState(sb?.bass ?? 0);
  const [trebleDraft, setTrebleDraft] = useState(sb?.treble ?? 0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sb) return;
    setVolDraft(sb.volume);
    setBassDraft(sb.bass);
    setTrebleDraft(sb.treble);
  }, [sb?.volume, sb?.bass, sb?.treble]);

  const send = async (cmd: SoundbarCommandPayload, okText?: string) => {
    setBusy(true);
    try {
      await props.onCommand(cmd);
      if (okText) notify(okText);
    } catch (err) {
      notify(errorText(err, "控制回音壁失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const applyScene = async (scene: SceneKey) => {
    setBusy(true);
    try {
      if (scene === "reference") {
        await props.onCommand({ cmd: "set_bass", bass: 0 });
        await props.onCommand({ cmd: "set_treble", treble: 0 });
        await props.onCommand({ cmd: "set_loudness", enabled: false });
      } else if (scene === "music") {
        await props.onCommand({ cmd: "set_bass", bass: 2 });
        await props.onCommand({ cmd: "set_treble", treble: 1.5 });
        await props.onCommand({ cmd: "set_loudness", enabled: true });
      } else if (scene === "cinema") {
        await props.onCommand({ cmd: "set_bass", bass: 5 });
        await props.onCommand({ cmd: "set_treble", treble: 3 });
        await props.onCommand({ cmd: "set_loudness", enabled: true });
      } else {
        await props.onCommand({ cmd: "set_bass", bass: -4 });
        await props.onCommand({ cmd: "set_treble", treble: 0 });
        await props.onCommand({ cmd: "set_loudness", enabled: true });
      }
      notify("已切换回音壁音效");
    } catch (err) {
      notify(errorText(err, "切换音效失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const brightnessVal = String(
    sb?.display_brightness === 0
      ? 0
      : (sb?.display_brightness ?? 100) <= 35
        ? 25
        : (sb?.display_brightness ?? 100) <= 75
          ? 50
          : 100,
  );

  return (
    <Panel
      title={sb?.reachable ? `${sb.model} 遥控器` : "音箱音量与遥控"}
      count={
        reachable ? (
          <StatusBadge tone={online ? "success" : "warning"}>
            {online ? "已开机" : "待机中"}
          </StatusBadge>
        ) : undefined
      }
      actions={
        <>
          {reachable && (
            <>
              <Button
                size="sm"
                variant={sb?.muted ? "default" : "outline"}
                disabled={busy}
                onClick={() =>
                  void send(
                    { cmd: "set_mute", muted: !sb?.muted },
                    sb?.muted ? "已取消静音" : "回音壁已静音",
                  )
                }
              >
                {sb?.muted ? <VolumeX /> : <Volume2 />}
                {sb?.muted ? "取消静音" : "静音"}
              </Button>
              <Button
                size="sm"
                variant={online ? "outline" : "default"}
                disabled={busy}
                onClick={() =>
                  void send(
                    { cmd: "set_power", online: !online },
                    online ? "回音壁已待机" : "回音壁已唤醒开机",
                  )
                }
              >
                <Power />
                {online ? "待机" : "开机"}
              </Button>
            </>
          )}
          <IconButton
            size="sm"
            variant="outline"
            label="刷新回音壁状态"
            icon={<RefreshCw />}
            onClick={() => void props.onRefresh()}
          />
        </>
      }
    >
      {!reachable ? (
        <FormSection>
          <InlineAlert tone="info" title="当前使用通用无线音量">
            连上 TCL Q95K 后将自动解锁物理功放音量、高低音与屏幕灯光直控。
          </InlineAlert>
          <FormField label="无线输出音量" htmlFor="fallback-vol" full>
            <Slider
              id="fallback-vol"
              label="无线输出音量"
              min={0}
              max={100}
              step={1}
              unit="%"
              withInput
              value={props.fallbackVolumePct}
              onChange={props.onFallbackPreview}
              onCommit={(v) => void props.onFallbackCommit(v)}
            />
          </FormField>
        </FormSection>
      ) : (
        <FormSection>
          <FormField
            label={`主音量（已开启记忆 · 默认 20 / 上限 ${volMax}）`}
            htmlFor="remote-vol"
            full
          >
            <Slider
              id="remote-vol"
              label="回音壁主音量"
              min={0}
              max={volMax}
              step={1}
              unit="%"
              withInput
              value={volDraft}
              onChange={setVolDraft}
              onCommit={(v) => void send({ cmd: "set_volume", volume: v })}
            />
          </FormField>

          <FormField label="音效场景" htmlFor="remote-scene" full>
            <SegmentedControl
              label="音效场景"
              disabled={busy}
              value={sb ? currentScene(sb) : "music"}
              onValueChange={(v) => void applyScene(v as SceneKey)}
              options={[
                { value: "reference", label: "原声" },
                { value: "music", label: "音乐" },
                { value: "cinema", label: "影院" },
                { value: "night", label: "夜间" },
              ]}
            />
          </FormField>

          <FormField label="低音炮 (Bass)" htmlFor="remote-bass" full>
            <Slider
              id="remote-bass"
              label="低音炮增益"
              min={-10}
              max={10}
              step={1}
              unit=" dB"
              withInput
              value={bassDraft}
              onChange={setBassDraft}
              onCommit={(v) => void send({ cmd: "set_bass", bass: v })}
            />
          </FormField>

          <FormField label="高音清晰度 (Treble)" htmlFor="remote-treble" full>
            <Slider
              id="remote-treble"
              label="高音增益"
              min={-10}
              max={10}
              step={1}
              unit=" dB"
              withInput
              value={trebleDraft}
              onChange={setTrebleDraft}
              onCommit={(v) => void send({ cmd: "set_treble", treble: v })}
            />
          </FormField>

          <FormField label="机身屏幕灯光" htmlFor="remote-led" full>
            <SegmentedControl
              label="机身屏幕灯光"
              disabled={busy}
              value={brightnessVal}
              onValueChange={(v) =>
                void send({ cmd: "set_display_brightness", brightness: Number(v) })
              }
              options={[
                { value: "0", label: "熄屏" },
                { value: "25", label: "微亮" },
                { value: "50", label: "柔和" },
                { value: "100", label: "明亮" },
              ]}
            />
          </FormField>
        </FormSection>
      )}
    </Panel>
  );
}
