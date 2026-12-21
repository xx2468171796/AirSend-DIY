// 本页用 T06 日志 / 时间线页（PAGE-TEMPLATES.md §T06）
import { useMemo, useState } from "react";
import {
  Activity,
  Cpu,
  Download,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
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
  LocalOutput,
  SessionStatus,
  SoundbarStatus,
  StreamingInfo,
} from "./types";

const RESULT_BADGES = {
  ok: { label: "成功", tone: "success" },
  warning: { label: "提示", tone: "warning" },
  failed: { label: "异常", tone: "danger" },
} as const;

export interface DiagnosticsPageProps {
  activeStreams: StreamingInfo[];
  sessionStatus: SessionStatus | undefined;
  soundbar: SoundbarStatus | undefined;
  localOutput: LocalOutput;
  eqPresetLabel: string;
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
        description="实时查看 WASAPI 应用级抓音队列、5 段 Biquad 数字均衡器状态、ALAC 编码与 RTP 发送端抖动统计。"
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
          description="每 3 秒自动同步推流会话状态，播放期间对回音壁 8080 零轮询打扰。"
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
              key: "out",
              label: "双端出声模式",
              icon: <ShieldCheck />,
              value: props.localOutput === "sync" ? "电脑+回音壁" : "回音壁独播",
              note: props.localOutput === "sync" ? "双端同步发声中" : "电脑物理端点已静音",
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
              key: "eq",
              label: "当前调音模式",
              icon: <SlidersHorizontal />,
              value: props.eqPresetLabel,
              note: "5 段 Biquad + Q95K 硬件 DSP",
            },
            {
              key: "apps",
              label: "识别音频进程",
              icon: <Cpu />,
              value: props.runningAppCount,
              unit: "个",
              note: "WASAPI Process Loopback",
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
          description="可直接一键复制完整 JSON 用于链路复盘与抖动核查。"
        >
          <CopyBlock
            label="AirSend-DIY 实时音频诊断 JSON"
            value={props.diagnosticsJson || '{\n  "status": "点击右上角「刷新快照」获取实时统计"\n}'}
          />
        </Panel>

        <ResourcePanel
          title="本次会话操作与事件时间线"
          count={filteredLogs.length}
          unit="条"
          description="记录设备发现、推流启停、双端同播切换、单独软件路由与调音模式切换事件。"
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
              placeholder="搜索事件摘要、回音壁名称或调音模式"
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
