import { Bot, Copy } from "lucide-react";
import {
  Button,
  CopyableValue,
  DescriptionList,
  InlineAlert,
  Panel,
  StatusBadge,
  useLiveResource,
  useNotify,
} from "@ankotti/admin-ui";
import { fetchTelemetryIpc } from "./airSendHelpers";
import type { SoftwareEqConfig } from "./types";

export function AiTuningMonitorPanel(props: { softwareEq: SoftwareEqConfig }) {
  const notify = useNotify();
  const live = useLiveResource("airsend-dsp-telemetry", fetchTelemetryIpc, { intervalMs: 1500 });

  const port = live.data?.ai_api_port ?? 18960;
  const t = live.data?.telemetry;
  const baseUrl = `http://127.0.0.1:${port}`;

  const copyAiPrompt = () => {
    const promptText = `请直接通过本机 AirSend-DIY 实时声学接口 (${baseUrl}) 帮我监控当前播放音乐的 10 段频谱并精细调音：\n1. 先请求 GET ${baseUrl}/api/monitor 查看实时 10 段频谱 (spectrum_10_dbfs)、RMS/峰值余量与 ai_diagnosis；\n2. 通过 POST ${baseUrl}/api/tuning（或运行 node diy/ai-ctl.mjs eq ...）按 0.1dB 精度调整 bands_10_db、dialog_clarity、warmth、subsonic_filter、bass_db、treble_db 或 POST ${baseUrl}/api/channels 调整低音炮分频点 crossover_hz。`;
    void navigator.clipboard.writeText(promptText).then(
      () => notify("已复制给 AI 的一键实时监控与调音指令"),
      () => notify("复制失败，请手动复制下方接口地址", "error"),
    );
  };

  const copyEqJson = () => {
    void navigator.clipboard.writeText(JSON.stringify(props.softwareEq, null, 2)).then(
      () => notify("已复制当前精细调音 JSON 配置"),
      () => notify("复制 JSON 失败", "error"),
    );
  };

  return (
    <Panel
      title="实时 10 频段声学频谱监控 & AI 自动调音直控接口"
      description="内置 127.0.0.1 本地声学遥测与控制服务：任何 AI 助手（Claude Code / Codex / Cursor / Antigravity）均可通过 HTTP JSON 或 diy/ai-ctl.mjs 实时读取正在播放的 10 段频谱能量并直接闭环微调每一项 0.1dB 参数。"
      actions={
        <>
          <Button size="sm" variant="outline" onClick={copyEqJson}>
            <Copy />
            复制当前调音 JSON
          </Button>
          <Button size="sm" onClick={copyAiPrompt}>
            <Bot />
            复制给 AI 的调音指令
          </Button>
        </>
      }
    >
      {t && (
        <InlineAlert
          tone={t.limiter_reduction_db >= 1.8 ? "warning" : t.is_playing_audio ? "success" : "info"}
          title={
            t.is_playing_audio
              ? `实时声学诊断（RMS ${t.rms_dbfs.toFixed(1)} dBFS · 峰值 ${t.peak_dbfs.toFixed(1)} dBFS · 限幅 -${t.limiter_reduction_db.toFixed(1)} dB）`
              : "等待音乐播放以采集实时频谱"
          }
        >
          {t.ai_diagnosis.join("；")}
        </InlineAlert>
      )}

      <DescriptionList
        columns={3}
        items={[
          {
            label: "AI 直控服务状态",
            value: <StatusBadge tone="success">运行中 ({baseUrl})</StatusBadge>,
          },
          {
            label: "AI 实时监控接口",
            value: <CopyableValue variant="inline" value={`${baseUrl}/api/monitor`} label="AI 监控 URL" />,
          },
          {
            label: "AI 命令行调音工具",
            value: <CopyableValue variant="inline" value="node diy/ai-ctl.mjs monitor" label="AI CLI 命令" />,
          },
          ...(t
            ? t.spectrum_labels.map((lbl, idx) => ({
                label: `${lbl} 实时频段电平`,
                value: t.is_playing_audio
                  ? `${(t.spectrum_10_dbfs[idx] ?? -96).toFixed(1)} dBFS`
                  : "静音待机",
              }))
            : []),
        ]}
      />
    </Panel>
  );
}
