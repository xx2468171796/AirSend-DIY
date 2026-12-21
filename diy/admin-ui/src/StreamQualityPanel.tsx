import { Wifi } from "lucide-react";
import {
  Button,
  ChoiceTiles,
  FormField,
  FormSection,
  InlineAlert,
  Panel,
} from "@ankotti/admin-ui";
import type { StreamQualityMode, StreamQualityPresetInfo } from "./types";

export function StreamQualityPanel(props: {
  quality: StreamQualityMode;
  presets: StreamQualityPresetInfo[];
  latencyMs: number;
  onSelectQuality: (q: StreamQualityMode) => Promise<void>;
  onApplyRecommendedLatency: (ms: number) => Promise<void>;
}) {
  const active = props.presets.find((p) => p.id === props.quality) ?? props.presets[0];
  const recLat = active?.recommended_latency_ms ?? 320;

  return (
    <Panel
      title="无线推送音质与弱网 Wi-Fi 抗卡顿档位（播放途中不断连秒切）"
      description="默认采用 Apple ALAC 44.1kHz/16-bit CD 母带级 100% 真无损传输（音质高于蓝牙 3 倍以上）；当遇到隔墙、路由器拥堵或 Wi-Fi 信号弱时，可切至省流抗抖档位把无线数据包体积缩小 30%–65%，仅压缩无线流而不影响电脑本机音质。"
      actions={
        active && props.latencyMs !== recLat ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void props.onApplyRecommendedLatency(recLat)}
          >
            <Wifi />
            同步套用推荐缓冲 ({recLat} ms)
          </Button>
        ) : undefined
      }
    >
      <InlineAlert
        tone={props.quality === "lossless" ? "success" : "info"}
        title={`当前无线传输音质：${active?.label ?? "原盘真无损"}（${active?.bitrate_hint ?? "~950 kbps"}）`}
      >
        {props.quality === "lossless"
          ? "当前处于 44.1kHz / 16-bit 零损耗真无损模式；若后续 Wi-Fi 信号变弱偶发断流，可随时点击下方「弱网流畅档」或「极弱信号保连档」立即降码率稳流。"
          : `已启用无线省流抗丢包编码，电脑本机音箱仍保持 16-bit 全无损回放；建议搭配 ${recLat} ms 缓冲档位获得最佳抗波动效果。`}
      </InlineAlert>

      <FormSection>
        <FormField label="选择无线推送音质 / Wi-Fi 信号适配档位" htmlFor="stream-quality-tiles" full>
          <ChoiceTiles
            id="stream-quality-tiles"
            label="无线推送音质档位"
            columns={2}
            value={props.quality}
            onValueChange={(val) => void props.onSelectQuality(val as StreamQualityMode)}
            options={props.presets.map((p) => ({
              value: p.id,
              label: `${p.label} · ${p.bitrate_hint}`,
              hint: p.description,
            }))}
          />
        </FormField>
      </FormSection>
    </Panel>
  );
}
