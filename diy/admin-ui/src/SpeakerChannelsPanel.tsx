import { useEffect, useRef, useState } from "react";
import { RotateCcw, Speaker, Volume2, VolumeX } from "lucide-react";
import {
  Button,
  ButtonGroup,
  FormField,
  FormSection,
  InlineAlert,
  Panel,
  Slider,
  Switch,
} from "@ankotti/admin-ui";
import {
  DEFAULT_SPEAKER_CHANNELS,
  hwVolFromAirplayScalar,
} from "./airSendHelpers";
import type {
  PcAudioState,
  ReceiverVolumeItem,
  SpeakerChannelsConfig,
  StreamingInfo,
} from "./types";

export function SpeakerChannelsPanel(props: {
  streaming: boolean;
  activeStreams: StreamingInfo[];
  receiverVolumes: ReceiverVolumeItem[];
  primaryVolumePct: number;
  volMax: number;
  pcAudio: PcAudioState;
  channels: SpeakerChannelsConfig;
  onPcVolumeDrag: (pct: number) => void;
  onPcVolumeCommit: (pct: number) => Promise<void>;
  onPcMuteChange: (muted: boolean) => Promise<void>;
  onPrimaryVolumeDrag: (pct: number) => void;
  onPrimaryVolumeCommit: (pct: number) => Promise<void>;
  onSingleReceiverVolume: (ip: string, port: number, pct: number) => Promise<void>;
  onDisconnectReceiver: (ip: string, port: number) => Promise<void>;
  onSaveChannels: (next: SpeakerChannelsConfig) => Promise<void>;
  onTestUnit: (unit: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<SpeakerChannelsConfig>(
    props.channels ?? DEFAULT_SPEAKER_CHANNELS,
  );
  const [rxDrafts, setRxDrafts] = useState<Record<string, number>>({});
  const pushAtRef = useRef(0);

  useEffect(() => {
    if (props.channels) setDraft(props.channels);
  }, [props.channels]);

  useEffect(() => {
    const map: Record<string, number> = {};
    for (const r of props.receiverVolumes) {
      map[`${r.ip}:${r.port}`] = Math.min(props.volMax, hwVolFromAirplayScalar(r.volume));
    }
    setRxDrafts(map);
  }, [props.receiverVolumes, props.volMax]);

  const liveDragChannel = (patch: Partial<SpeakerChannelsConfig>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    const now = Date.now();
    if (now - pushAtRef.current >= 70) {
      pushAtRef.current = now;
      void props.onSaveChannels(next);
    }
  };

  const commitChannel = (patch: Partial<SpeakerChannelsConfig>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    void props.onSaveChannels(next);
  };

  const units: Array<{
    id: string;
    title: string;
    hint: string;
    pct: number;
    max: number;
    muted: boolean;
    onPctDrag: (v: number) => void;
    onPctCommit: (v: number) => void;
    onMute: (m: boolean) => void;
  }> = [
    {
      id: "front_left",
      title: "左前主音箱 (Front L)",
      hint: "独立控制回音壁左侧主发声单元音量（0–150%）或单独静音",
      pct: draft.front_left_pct,
      max: 150,
      muted: draft.front_left_muted,
      onPctDrag: (v) => liveDragChannel({ front_left_pct: v }),
      onPctCommit: (v) => commitChannel({ front_left_pct: v }),
      onMute: (m) => commitChannel({ front_left_muted: m }),
    },
    {
      id: "center",
      title: "中置人声音箱 (Center)",
      hint: "独立控制正中央对白与歌手人声中置频段（180Hz–5kHz 同相分量）",
      pct: draft.center_pct,
      max: 150,
      muted: draft.center_muted,
      onPctDrag: (v) => liveDragChannel({ center_pct: v }),
      onPctCommit: (v) => commitChannel({ center_pct: v }),
      onMute: (m) => commitChannel({ center_muted: m }),
    },
    {
      id: "front_right",
      title: "右前主音箱 (Front R)",
      hint: "独立控制回音壁右侧主发声单元音量（0–150%）或单独静音",
      pct: draft.front_right_pct,
      max: 150,
      muted: draft.front_right_muted,
      onPctDrag: (v) => liveDragChannel({ front_right_pct: v }),
      onPctCommit: (v) => commitChannel({ front_right_pct: v }),
      onMute: (m) => commitChannel({ front_right_muted: m }),
    },
    {
      id: "subwoofer",
      title: "独立无线低音炮 (Subwoofer ≤115Hz)",
      hint: "单独拉高或一键彻底关掉无线低音炮（深夜开启静音可完全消除震楼低频，人声不受影响）",
      pct: draft.subwoofer_pct,
      max: 180,
      muted: draft.subwoofer_muted,
      onPctDrag: (v) => liveDragChannel({ subwoofer_pct: v }),
      onPctCommit: (v) => commitChannel({ subwoofer_pct: v }),
      onMute: (m) => commitChannel({ subwoofer_muted: m }),
    },
    {
      id: "surround",
      title: "左/右无线后环绕音箱 (Rear Surrounds)",
      hint: "驱动 Q95K Illusonic 环绕芯片的反相空间差信号（静音后收拢至前方条形音箱，拉高后环绕包围感倍增）",
      pct: draft.surround_pct,
      max: 180,
      muted: draft.surround_muted,
      onPctDrag: (v) => liveDragChannel({ surround_pct: v }),
      onPctCommit: (v) => commitChannel({ surround_pct: v }),
      onMute: (m) => commitChannel({ surround_muted: m }),
    },
  ];

  return (
    <>
      <Panel
        title="多音箱设备独立音量与开关（每台音箱单独调音）"
        description="分别单独控制电脑本机音箱与局域网内每一台已连接的 AirPlay 无线音箱，支持多台音箱各自不同音量或单独静音。"
      >
        <FormSection>
          <FormField
            label={`电脑本机音箱（${props.pcAudio.endpoint_name ?? "本机声卡"}）`}
            htmlFor="ind-pc-vol"
            hint={props.pcAudio.muted ? "已单独静音电脑本机音箱" : "电脑音箱独立输出音量"}
          >
            <Slider
              id="ind-pc-vol"
              label="电脑本机音箱独立音量"
              min={0}
              max={100}
              step={1}
              unit="%"
              withInput
              value={props.pcAudio.volume_pct}
              onChange={props.onPcVolumeDrag}
              onCommit={(v) => void props.onPcVolumeCommit(v)}
            />
          </FormField>

          <FormField label="电脑音箱独立发声开关" htmlFor="ind-pc-enable">
            <Switch
              id="ind-pc-enable"
              checked={!props.pcAudio.muted}
              onCheckedChange={(on) => void props.onPcMuteChange(!on)}
            />
          </FormField>

          {props.activeStreams.length === 0 ? (
            <InlineAlert tone="info" title="当前暂未连接无线音箱">
              在「无线音箱与推流」页连接 1 台或多台 AirPlay 音箱后，每一台无线音箱都会在此处出现独立音量推子与单独开关。
            </InlineAlert>
          ) : (
            props.activeStreams.map((s, idx) => {
              const key = `${s.ip}:${s.port}`;
              const isPrimary = idx === 0 && props.activeStreams.length === 1;
              const val = isPrimary ? props.primaryVolumePct : (rxDrafts[key] ?? props.primaryVolumePct);
              return (
                <FormField
                  key={key}
                  label={`无线音箱 #${idx + 1}：${s.name} (${s.ip})`}
                  htmlFor={`ind-rx-${idx}`}
                  hint="拖动单独调整该台无线音箱音量，或右侧一键单独静音/移除该音箱"
                  full
                >
                  <Slider
                    id={`ind-rx-${idx}`}
                    label={`${s.name} 独立音量`}
                    min={0}
                    max={props.volMax}
                    step={1}
                    unit="%"
                    withInput
                    value={val}
                    onChange={(v) => {
                      if (isPrimary) props.onPrimaryVolumeDrag(v);
                      else setRxDrafts((prev) => ({ ...prev, [key]: v }));
                    }}
                    onCommit={(v) => {
                      if (isPrimary) void props.onPrimaryVolumeCommit(v);
                      else void props.onSingleReceiverVolume(s.ip, s.port, v);
                    }}
                  />
                  <ButtonGroup label={`${s.name} 独立控制`}>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (isPrimary) void props.onPrimaryVolumeCommit(0);
                        else {
                          setRxDrafts((prev) => ({ ...prev, [key]: 0 }));
                          void props.onSingleReceiverVolume(s.ip, s.port, 0);
                        }
                      }}
                    >
                      <VolumeX />
                      单独静音此音箱
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void props.onDisconnectReceiver(s.ip, s.port)}
                    >
                      单独断开此音箱
                    </Button>
                  </ButtonGroup>
                </FormField>
              );
            })
          )}
        </FormSection>
      </Panel>

      <Panel
        title="回音壁各子音箱与声道单元独立分控（左前 / 中置 / 右前 / 无线低音炮 / 无线后环绕）"
        description="针对 TCL Q95K 9.1.4 多单元物理分频架构，通过可调 60–180Hz 四阶 Linkwitz-Riley 分频器与 Illusonic M/S 空间矩阵，单独调节每一组发声单元响度并支持单只音箱发声定位测试。"
        actions={
          <ButtonGroup label="子音箱快捷操作">
            <Button
              size="sm"
              variant={draft.subwoofer_muted ? "default" : "outline"}
              onClick={() => commitChannel({ subwoofer_muted: !draft.subwoofer_muted })}
            >
              <Speaker />
              {draft.subwoofer_muted ? "恢复无线低音炮" : "一键只关无线低音炮"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => commitChannel({ ...DEFAULT_SPEAKER_CHANNELS })}
            >
              <RotateCcw />
              全部恢复 100%
            </Button>
          </ButtonGroup>
        }
      >
        <FormSection>
          <FormField
            label={`无线低音炮 LR4 分频点 (${draft.crossover_hz ?? 120} Hz · 60–180 Hz 可调)`}
            htmlFor="ch-sub-xover"
            hint="低于该频率交由无线低音炮负责，高于该频率交由条形主音箱与无线后环绕负责（Q95K 客厅推荐 105–125 Hz）"
          >
            <Slider
              id="ch-sub-xover"
              label="无线低音炮分频点"
              min={60}
              max={180}
              step={5}
              unit=" Hz"
              withInput
              value={draft.crossover_hz ?? 120}
              onChange={(v) => liveDragChannel({ crossover_hz: v })}
              onCommit={(v) => commitChannel({ crossover_hz: v })}
            />
          </FormField>

          <FormField
            label={`后置环绕高频滋滋声消噪柔化 (${draft.surround_deharsh ?? 55}% · 仅滤除后置高频毛刺)`}
            htmlFor="ch-sur-deharsh"
            hint="专门滤除送往后置环绕音箱 (Side 差信号) 的镲片/电吉他高频滋滋声，前方条形主音箱人声 100% 保持清澈通透！"
          >
            <Slider
              id="ch-sur-deharsh"
              label="后置环绕高频消噪柔化"
              min={0}
              max={100}
              step={5}
              unit="%"
              withInput
              value={draft.surround_deharsh ?? 55}
              onChange={(v) => liveDragChannel({ surround_deharsh: v })}
              onCommit={(v) => commitChannel({ surround_deharsh: v })}
            />
          </FormField>

          {units.map((u) => (
            <FormField
              key={u.id}
              label={`${u.title}${u.muted ? "（已单独静音）" : ` · ${u.pct}%`}`}
              htmlFor={`ch-${u.id}`}
              hint={u.hint}
              full
            >
              <Slider
                id={`ch-${u.id}`}
                label={u.title}
                min={0}
                max={u.max}
                step={5}
                unit="%"
                withInput
                disabled={u.muted}
                value={u.pct}
                onChange={u.onPctDrag}
                onCommit={u.onPctCommit}
              />
              <ButtonGroup label={`${u.title} 开关与试音`}>
                <Button
                  size="sm"
                  variant={u.muted ? "default" : "outline"}
                  onClick={() => u.onMute(!u.muted)}
                >
                  {u.muted ? "解除该单元静音" : "单独静音该单元"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!props.streaming}
                  disabledReason={!props.streaming ? "连接回音壁推流后可发射单音箱定位测试音" : undefined}
                  onClick={() => void props.onTestUnit(u.id)}
                >
                  <Volume2 />
                  单独试音 (听方位)
                </Button>
              </ButtonGroup>
            </FormField>
          ))}
        </FormSection>
      </Panel>
    </>
  );
}
