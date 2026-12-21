// 本页用 T01 工作台单屏双栏模板（PAGE-TEMPLATES.md §T01 SplitLayout）
import { useEffect, useMemo, useState } from "react";
import { Pause, Play, Plus, Radio, RefreshCw, Speaker } from "lucide-react";
import {
  ActionList,
  AppearanceButton,
  Button,
  ChipGroup,
  Choice,
  FormDialog,
  FormField,
  FormFieldErrors,
  FormSection,
  IconButton,
  InlineAlert,
  Input,
  PageBody,
  PageHeader,
  Panel,
  SegmentedControl,
  Slider,
  SplitLayout,
  StatePanel,
  StatusBadge,
  useNotify,
} from "@ankotti/admin-ui";
import { SoundbarRemoteCard } from "./SoundbarRemoteCard";
import { ManualDeviceDialog } from "./SpeakerDialogs";
import { WindowControls } from "./WindowControls";
import { backend } from "./ipc";
import { primaryIpOf, type LocalOutput, type RoutingMode } from "./types";
import { useAirSendState } from "./useAirSendState";

export function App() {
  const notify = useNotify();
  const s = useAirSendState();
  const [manualOpen, setManualOpen] = useState(false);
  const [customAppOpen, setCustomAppOpen] = useState(false);
  const [customExe, setCustomExe] = useState("");

  const streaming = s.activeStreams.length > 0;
  const activeStream = s.activeStreams[0];

  const appOptions = useMemo(() => {
    const map = new Map<string, { label: string; playing: boolean }>();
    for (const app of s.runningApps) {
      map.set(app.exe_name.toLowerCase(), {
        label: app.is_playing ? `${app.display_name}（正在发声）` : app.display_name,
        playing: app.is_playing,
      });
    }
    const activeList =
      s.routing.mode === "exclude_apps" ? s.routing.excluded_apps : s.routing.selected_apps;
    for (const item of activeList) {
      const k = item.exe_name.toLowerCase();
      if (!map.has(k)) {
        map.set(k, { label: item.display_name, playing: false });
      }
    }
    return [...map.entries()].map(([value, info]) => ({ value, label: info.label }));
  }, [s.runningApps, s.routing]);

  const appNameLookup = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of s.runningApps) m.set(a.exe_name.toLowerCase(), a.display_name);
    for (const a of s.routing.selected_apps) m.set(a.exe_name.toLowerCase(), a.display_name);
    for (const a of s.routing.excluded_apps) m.set(a.exe_name.toLowerCase(), a.display_name);
    return m;
  }, [s.runningApps, s.routing]);

  const checkedApps = useMemo(() => {
    const list =
      s.routing.mode === "exclude_apps" ? s.routing.excluded_apps : s.routing.selected_apps;
    return list.map((a) => a.exe_name.toLowerCase());
  }, [s.routing]);

  const endpointChoices = useMemo(
    () => [
      { value: "__default__", label: "自动跟随系统默认播放设备（推荐）" },
      ...s.audioEndpoints.map((ep) => ({
        value: ep.id,
        label: `${ep.name}${ep.is_default ? "（当前默认）" : ""}`,
      })),
    ],
    [s.audioEndpoints],
  );

  const latencyChoice = [250, 320, 450, 600].includes(s.latencyMs) ? String(s.latencyMs) : "320";
  const outputChoice = streaming ? s.routing.local_output : "local_only";
  const [syncDraft, setSyncDraft] = useState(s.routing.sync_delay_ms);
  useEffect(() => setSyncDraft(s.routing.sync_delay_ms), [s.routing.sync_delay_ms]);

  return (
    <div className="airsend-frame">
      <header className="airsend-topbar">
        <div className="airsend-brand">
          <span className="airsend-logo">
            <Radio />
          </span>
          <span>AirSend-DIY</span>
          {streaming && activeStream ? (
            <StatusBadge tone="success">
              正在播放：{activeStream.name} · {s.latencyMs}ms
            </StatusBadge>
          ) : (
            <StatusBadge tone="neutral">未连接回音壁</StatusBadge>
          )}
        </div>
        <div className="airsend-actions">
          <AppearanceButton />
          <WindowControls />
        </div>
      </header>

      <main className="airsend-main">
        {/* admin-ui-audit-ignore page-title: 单屏桌面小工具不包多层侧栏外壳，隐藏 PageHeader 仅提供无障碍路标 */}
        <PageHeader title="AirSend-DIY 无线投音与回音壁直控" />
        <PageBody>
          <SplitLayout
            railWidth={390}
            rail={
              <SoundbarRemoteCard
                soundbar={s.soundbar}
                fallbackVolumePct={s.fallbackVolumePct}
                onFallbackPreview={s.setFallbackVolumePct}
                onFallbackCommit={s.handleFallbackVolume}
                onRefresh={() => s.refreshSoundbar()}
                onCommand={s.handleSoundbarCmd}
              />
            }
          >
            <Panel
              title="1. 选择回音壁"
              flush
              actions={
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setManualOpen(true)}
                  >
                    <Plus />
                    手动输 IP
                  </Button>
                  <IconButton
                    size="sm"
                    variant="outline"
                    label="重新扫描局域网音箱"
                    icon={<RefreshCw />}
                    onClick={() => {
                      void s.startDiscoveryScan().then(() => notify("正在重新扫描音箱"));
                    }}
                  />
                </>
              }
            >
              {s.streamError && (
                <InlineAlert
                  tone="error"
                  title="连接提示"
                  action={
                    <Button size="sm" variant="ghost" onClick={() => s.setStreamError(null)}>
                      知道了
                    </Button>
                  }
                >
                  {s.streamError}
                </InlineAlert>
              )}

              {s.devices.length === 0 ? (
                <StatePanel
                  kind="empty"
                  title="正在搜索局域网内的回音壁…"
                  message="没搜到时可点右上角「手动输 IP」直接填 192.168.5.109"
                  action={
                    <Button size="sm" onClick={() => setManualOpen(true)}>
                      <Plus />
                      手动输入回音壁 IP
                    </Button>
                  }
                />
              ) : (
                <ActionList
                  label="局域网音箱列表"
                  actionStyle="buttons"
                  items={s.devices.map((d) => {
                    const ip = primaryIpOf(d);
                    const isActive = s.activeStreams.some(
                      (st) => st.ip === ip && st.port === d.port,
                    );
                    const isConnecting = s.busyDeviceId === d.id;
                    return {
                      key: d.id,
                      icon: <Speaker />,
                      tone: isActive ? "brand" : "neutral",
                      title: <strong>{d.name}</strong>,
                      detail: `${ip} · ${d.supports_airplay2 ? "AirPlay 2 无损直连" : "AirPlay"}`,
                      badge: isConnecting ? (
                        <StatusBadge tone="info">连接中…</StatusBadge>
                      ) : isActive ? (
                        <StatusBadge tone="success">播放中</StatusBadge>
                      ) : undefined,
                      actions: [
                        isActive
                          ? {
                              key: "stop",
                              label: "停止播放",
                              icon: <Pause />,
                              disabled: s.actionBusy,
                              onSelect: () => void s.handleStopAll(),
                            }
                          : {
                              key: "play",
                              label: "连接播放",
                              primary: true,
                              icon: <Play />,
                              disabled: s.actionBusy || d.available === false,
                              onSelect: () => void s.handleConnect(d),
                            },
                      ],
                    };
                  })}
                />
              )}
            </Panel>

            <Panel
              title="2. 播什么声音（播放中可随时切）"
              actions={
                s.routing.mode !== "system_all" ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setCustomAppOpen(true)}>
                      <Plus />
                      其他软件
                    </Button>
                    <IconButton
                      size="sm"
                      variant="outline"
                      label="刷新正在运行的软件"
                      icon={<RefreshCw />}
                      onClick={() => void s.refreshApps()}
                    />
                  </>
                ) : undefined
              }
            >
              <FormSection>
                <FormField label="声音范围" htmlFor="simple-routing-mode" full>
                  <SegmentedControl
                    label="声音范围"
                    value={s.routing.mode}
                    onValueChange={(m) => void s.handleModeChange(m as RoutingMode)}
                    options={[
                      { value: "system_all", label: "电脑全部声音" },
                      { value: "selected_apps", label: "只播选中软件" },
                      { value: "exclude_apps", label: "排除微信等提示音" },
                    ]}
                  />
                </FormField>

                {s.routing.mode !== "system_all" && (
                  <FormField
                    label={
                      s.routing.mode === "selected_apps"
                        ? "点选要投到回音壁的软件（点亮即播，可多选）"
                        : "点选不让进回音壁的软件（点亮即屏蔽）"
                    }
                    htmlFor="simple-app-chips"
                    full
                  >
                    <ChipGroup
                      label="选择软件"
                      value={checkedApps}
                      onValueChange={(next) => void s.handleAppChipsChange(next, appNameLookup)}
                      options={appOptions}
                    />
                  </FormField>
                )}

                <FormField
                  label="无线延迟档位"
                  htmlFor="simple-latency"
                  full
                  hint="Q95K 无线低音炮与后环绕同步需至少 220ms，推荐 320ms 彻底不断续且比手机快 8 倍"
                >
                  <SegmentedControl
                    label="无线延迟档位"
                    disabled={s.actionBusy}
                    value={latencyChoice}
                    onValueChange={(v) => void s.handleApplyLatency(Number(v))}
                    options={[
                      { value: "250", label: "250ms 极速" },
                      { value: "320", label: "320ms 推荐" },
                      { value: "450", label: "450ms 影音" },
                      { value: "600", label: "600ms 超稳" },
                    ]}
                  />
                </FormField>

                <FormField
                  label="谁来响"
                  htmlFor="simple-local-output"
                  full
                  hint={
                    outputChoice === "sync"
                      ? "电脑声音会自动延后，跟回音壁对齐一起响"
                      : outputChoice === "local_only"
                        ? "已断开回音壁，电脑自己正常出声"
                        : "电脑本机静音，只有回音壁出声"
                  }
                >
                  <SegmentedControl
                    label="谁来响"
                    disabled={s.actionBusy}
                    value={outputChoice}
                    onValueChange={(v) => {
                      if (v === "local_only") {
                        void s.handleStopAll();
                        return;
                      }
                      void s.handleLocalOutput(v as LocalOutput).then(() => {
                        const target = s.devices[0];
                        if (!streaming && target) void s.handleConnect(target);
                      });
                    }}
                    options={[
                      { value: "soundbar_only", label: "只回音壁" },
                      { value: "sync", label: "电脑+回音壁 同步" },
                      { value: "local_only", label: "只电脑" },
                    ]}
                  />
                </FormField>

                {outputChoice === "sync" && (
                  <FormField
                    label="同步校准：电脑声音延后"
                    htmlFor="simple-sync-delay"
                    full
                    hint="听到电脑比回音壁先响就往右拉，后响就往左拉"
                  >
                    <Slider
                      id="simple-sync-delay"
                      label="电脑声音延后"
                      min={0}
                      max={600}
                      step={10}
                      unit="ms"
                      withInput
                      value={syncDraft}
                      onChange={setSyncDraft}
                      onCommit={(v) => void s.handleSyncDelay(v)}
                    />
                  </FormField>
                )}

                {s.routing.mode === "system_all" && (
                  <FormField label="整机抓音声卡" htmlFor="simple-endpoint">
                    <Choice
                      label="整机抓音声卡"
                      value={s.audioOptions.device_id ?? "__default__"}
                      onChange={(val) =>
                        void s.handleSaveAudioOptions({
                          ...s.audioOptions,
                          device_id: val === "__default__" ? null : val,
                        })
                      }
                      options={endpointChoices}
                    />
                  </FormField>
                )}
              </FormSection>
            </Panel>
          </SplitLayout>
        </PageBody>
      </main>

      <ManualDeviceDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        onAdd={async (ip, port, name) => {
          const dev = await backend.addManualDevice(ip, port, name);
          s.discoveredRef.current.set(dev.id, dev);
          s.syncKnownDevices();
          await s.refreshSoundbar(ip).catch(() => {});
          notify(`已添加 ${dev.name}`);
        }}
      />

      <FormDialog
        open={customAppOpen}
        title="添加其他软件 (.exe)"
        description="输入软件进程名（如 CloudMusic.exe、foobar2000.exe），添加后点亮即可使用。"
        dirty={Boolean(customExe.trim())}
        submitLabel="添加"
        onClose={() => setCustomAppOpen(false)}
        onSubmit={async () => {
          if (!customExe.trim()) {
            throw new FormFieldErrors({ "custom-app-input": "请输入软件进程名，例如 CloudMusic.exe" });
          }
          await s.handleAddCustomApp(customExe);
          setCustomExe("");
          setCustomAppOpen(false);
        }}
      >
        <FormSection>
          <FormField label="软件进程名" htmlFor="custom-app-input" required full>
            <Input
              id="custom-app-input"
              placeholder="例如 CloudMusic.exe"
              value={customExe}
              onChange={(e) => setCustomExe(e.target.value)}
            />
          </FormField>
        </FormSection>
      </FormDialog>
    </div>
  );
}
