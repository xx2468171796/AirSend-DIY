// 本页用 T06 日志 / 时间线页（PAGE-TEMPLATES.md §T06）
import { useMemo, useState } from "react";
import {
  Activity,
  Clock,
  Cpu,
  Download,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import {
  Button,
  Choice,
  CopyBlock,
  LiveStatus,
  LogTimeline,
  PageBody,
  PageHeader,
  Panel,
  QueryBar,
  ResourcePanel,
  StatStrip,
  errorText,
  useNotify,
  type Freshness,
} from "@ankotti/admin-ui";
import type {
  ActivityEntry,
  AudioOptions,
  SessionStatus,
  SoundbarStatus,
  StreamingInfo,
} from "./types";

const RESULT_BADGES = {
  ok: { label: "成功", tone: "success" },
  warning: { label: "提示", tone: "warning" },
  failed: { label: "异常", tone: "danger" },
} as const;

const MUTE_LABELS: Record<string, string> = {
  inactive: "未启用本机静音",
  muted: "本机已静音（仅回音壁发声）",
  failed_restored: "静音已自动恢复",
  external_muted: "系统外部静音",
};

export interface DiagnosticsPageProps {
  activeStreams: StreamingInfo[];
  sessionStatus: SessionStatus | undefined;
  soundbar: SoundbarStatus | undefined;
  audioOptions: AudioOptions;
  latencyMs: number;
  runningAppCount: number;
  diagnosticsJson: string;
  logs: ActivityEntry[];
  liveState: Freshness;
  liveTime: number | null;
  onRefreshDiagnostics: () => Promise<void>;
}

export function DiagnosticsPage(props: DiagnosticsPageProps) {
  const notify = useNotify();
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [resultFilter, setResultFilter] = useState("all");

  const filteredLogs = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return props.logs.filter((entry) => {
      const hitKw =
        !kw ||
        entry.summary.toLowerCase().includes(kw) ||
        entry.target.toLowerCase().includes(kw) ||
        (entry.detail ?? "").toLowerCase().includes(kw);
      const hitRes = resultFilter === "all" || entry.result === resultFilter;
      return hitKw && hitRes;
    });
  }, [props.logs, query, resultFilter]);

  const downloadJson = async () => {
    try {
      await props.onRefreshDiagnostics();
      const blob = new Blob([props.diagnosticsJson], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `airsend-diy-diagnostics-${Date.now()}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      notify("已导出音频与 RTP 链路诊断快照 JSON");
    } catch (err) {
      notify(errorText(err, "导出诊断快照失败"), "error");
    }
  };

  return (
    <>
      <PageHeader
        title="运行诊断与会话日志"
        description="实时采集 WASAPI 环回抓取队列、ALAC 无损编码耗时、RTP ChaCha20-Poly1305 发送抖动与 gPTP 硬件时钟偏移指标，便于排查局域网无线音频抖动。"
        actions={
          <>
            <LiveStatus state={props.liveState} dataTime={props.liveTime} />
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void props.onRefreshDiagnostics().then(
                  () => notify("已刷新底层音频泵与 RTP 诊断快照"),
                  (err) => notify(errorText(err, "刷新诊断快照失败"), "error"),
                );
              }}
            >
              <RefreshCw />
              刷新快照
            </Button>
            <Button size="sm" onClick={() => void downloadJson()}>
              <Download />
              导出诊断 JSON
            </Button>
          </>
        }
      />

      <PageBody>
        <StatStrip
          title="实时传输链路健康度"
          description="每 3 秒自动同步底层音频泵、RTP 实时发送线程与 StreamSDK 8080 控制状态。"
          items={[
            {
              key: "gen",
              label: "推流会话代数",
              icon: <Activity />,
              value: props.sessionStatus?.generation ?? 0,
              unit: "代",
              note:
                props.activeStreams.length > 0
                  ? `活跃输出 ${props.activeStreams.length} 台`
                  : "当前空闲待命",
            },
            {
              key: "clock",
              label: "时钟同步协议",
              icon: <Clock />,
              value: props.audioOptions.legacy_timing ? "NTP" : "gPTP",
              note: props.audioOptions.legacy_timing
                ? "RTP PT=84 锚点同步"
                : "IEEE 1588 64-bit 纳秒硬件时钟",
            },
            {
              key: "lat",
              label: "协商缓冲目标",
              icon: <Radio />,
              value: props.latencyMs,
              unit: "ms",
              note: "44.1kHz / 16-bit / ALAC 352 帧每包",
            },
            {
              key: "mute",
              label: "本机声卡状态",
              icon: <ShieldCheck />,
              value: props.audioOptions.mute_local ? "本机静音" : "双端发声",
              note: MUTE_LABELS[props.sessionStatus?.mute_status ?? "inactive"] ?? "正常",
            },
            {
              key: "apps",
              label: "识别音频进程",
              icon: <Cpu />,
              value: props.runningAppCount,
              unit: "个",
              note: "WASAPI IAudioSessionEnumerator",
            },
            {
              key: "nsdk",
              label: "回音壁 8080 直控",
              icon: <Server />,
              value: props.soundbar?.reachable ? "在线" : "未连接",
              note: props.soundbar
                ? `${props.soundbar.model} (${props.soundbar.ip})`
                : "StreamSDK HTTP 接口",
            },
          ]}
        />

        <Panel
          title="底层音频泵与 RTP 统计快照"
          description="可直接一键复制完整 JSON 用于问题复盘与性能比对。"
        >
          <CopyBlock
            label="AirSend-DIY 实时音频诊断 JSON"
            value={props.diagnosticsJson || "{\n  \"status\": \"暂无活跃诊断快照\"\n}"}
          />
        </Panel>

        <ResourcePanel
          title="本次会话操作与事件时间线"
          count={filteredLogs.length}
          unit="条"
          description="记录设备发现、推流启停、音源热切换、延迟重协商与回音壁硬件控制事件。"
          filters={
            <QueryBar
              value={queryDraft}
              onChange={(v) => {
                setQueryDraft(v);
                setQuery(v);
              }}
              onSearch={() => setQuery(queryDraft)}
              onReset={() => {
                setQueryDraft("");
                setQuery("");
                setResultFilter("all");
              }}
              placeholder="搜索事件摘要、回音壁名称或 IP"
            >
              <Choice
                label="结果状态"
                value={resultFilter}
                onChange={setResultFilter}
                options={[
                  { value: "all", label: "状态：全部" },
                  { value: "ok", label: "成功" },
                  { value: "warning", label: "提示" },
                  { value: "failed", label: "异常" },
                ]}
              />
            </QueryBar>
          }
        >
          <LogTimeline
            caption="会话操作与事件记录"
            items={filteredLogs}
            getId={(e) => e.id}
            time={(e) => e.at}
            actor={(e) => ({ name: e.actor })}
            text={(e) => e.summary}
            target={(e) => e.target}
            result={(e) => RESULT_BADGES[e.result]}
            diff={(e) =>
              e.detail
                ? {
                    meta: [e.detail],
                    changes: [],
                  }
                : undefined
            }
            total={filteredLogs.length}
          />
        </ResourcePanel>
      </PageBody>
    </>
  );
}
