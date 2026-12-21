// 本页用 T08 设置 / 存档管理页（PAGE-TEMPLATES.md §T08）
import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Cloud,
  Copy,
  HardDrive,
  LogIn,
  LogOut,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Button,
  ButtonGroup,
  DescriptionList,
  FormField,
  FormSection,
  InlineAlert,
  Input,
  PageHeader,
  Panel,
  StatusBadge,
  Textarea,
  errorText,
  useNotify,
} from "@ankotti/admin-ui";
import {
  cloudProfilesApi,
  type ProfilesOverview,
  type SavedConfigProfile,
} from "./cloudProfilesApi";

function fmtTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

function summarizeProfile(p: SavedConfigProfile): string {
  const r = p.bundle.routing;
  const pcMode =
    r.pc_eq_mode === "independent_pc"
      ? "QCC3095独立调音"
      : r.pc_eq_mode === "shared"
        ? "双端共享调音"
        : "QCC3095原音直出";
  const deharsh = r.speaker_channels?.surround_deharsh ?? 55;
  return `回音壁预设: ${r.software_eq.preset} · ${pcMode} · 后置消噪: ${deharsh}% · 同步延迟: ${r.sync_delay_ms}ms · 缓冲: ${p.bundle.airplay_latency_ms}ms · 记忆音量: ${r.saved_hw_volume ?? 20}%`;
}

export function CloudProfilesPage(props: { onProfileApplied?: () => Promise<void> }) {
  const notify = useNotify();
  const [ov, setOv] = useState<ProfilesOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [hubUrl, setHubUrl] = useState("https://baolei.zygskins.cn");
  const [nameDraft, setNameDraft] = useState("客厅日常 Hi-Fi 黄金配置");
  const [noteDraft, setNoteDraft] = useState("TCL Q95K 纯净接管 + 后置消噪柔化 + QCC3095 原音直出");
  const [jsonBoxOpen, setJsonBoxOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState("");

  const reload = useCallback(async () => {
    try {
      const data = await cloudProfilesApi.getOverview();
      setOv(data);
      if (data.hub_url) setHubUrl(data.hub_url);
    } catch (err) {
      notify(errorText(err, "读取配置存档列表失败"), "error");
    }
  }, [notify]);

  useEffect(() => {
    void reload();
    let unsub: (() => void) | undefined;
    void cloudProfilesApi.subscribe(() => {
      void reload();
      notify("堡垒机云端账号与配置存档已自动同步");
    }).then((fn) => {
      unsub = fn;
    });
    return () => unsub?.();
  }, [reload, notify]);

  const handleLogin = async () => {
    setBusy(true);
    try {
      await cloudProfilesApi.startBaoleiLogin(hubUrl);
      notify("已在浏览器打开堡垒机统一登录页，登录完成后软件将自动接入并拉取你的云端配置");
    } catch (err) {
      notify(errorText(err, "启动堡垒机统一登录失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    setBusy(true);
    try {
      setOv(await cloudProfilesApi.syncCloud());
      notify("已完成本地与堡垒机云端配置存档双向合并同步");
    } catch (err) {
      notify(errorText(err, "云端同步失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (toCloud: boolean, overwriteId?: string) => {
    setBusy(true);
    try {
      const next = toCloud
        ? await cloudProfilesApi.pushCurrentToCloud(nameDraft, noteDraft, overwriteId)
        : await cloudProfilesApi.saveLocal(nameDraft, noteDraft, overwriteId);
      setOv(next);
      notify(toCloud ? "已保存当前全套声学配置并同步存档至堡垒机云端" : "已保存到本机离线配置存档");
    } catch (err) {
      notify(errorText(err, toCloud ? "上传云端存档失败" : "保存本地存档失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async (p: SavedConfigProfile) => {
    setBusy(true);
    try {
      setOv(await cloudProfilesApi.applyProfile(p.id));
      if (props.onProfileApplied) await props.onProfileApplied();
      notify(`已一键恢复全套配置存档「${p.name}」`);
    } catch (err) {
      notify(errorText(err, "恢复配置存档失败"), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCopyJson = async (id?: string) => {
    try {
      const raw = await cloudProfilesApi.exportJson(id);
      await navigator.clipboard.writeText(raw);
      setJsonDraft(raw);
      notify("配置存档 JSON 已复制到剪贴板");
    } catch (err) {
      notify(errorText(err, "导出配置 JSON 失败"), "error");
    }
  };

  return (
    <>
      <PageHeader
        title="堡垒机云端存储与本地多配置存档中心"
        description="使用安科帝堡垒机账号一键统一登录（OIDC PKCE 免密安全授权），将回音壁 10 段母带 EQ、QCC3095 电脑声卡独立调音、9.1.4 分音箱与后置消噪、双端同步延迟及电视 eARC 快照一键存档至堡垒机云端或本地磁盘，跨电脑随时恢复。"
        actions={
          <ButtonGroup label="云端同步总控操作">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void reload()}>
              <RefreshCw />
              刷新列表
            </Button>
            {ov?.logged_in ? (
              <>
                <Button size="sm" variant="default" disabled={busy} onClick={() => void handleSync()}>
                  <Cloud />
                  云端双向同步
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void cloudProfilesApi.logoutBaolei().then((next) => {
                      setOv(next);
                      notify("已退出堡垒机云端账号（本地存档依然完整保留）");
                    })
                  }
                >
                  <LogOut />
                  退出账号
                </Button>
              </>
            ) : (
              <Button size="sm" variant="default" disabled={busy} onClick={() => void handleLogin()}>
                <LogIn />
                使用堡垒机账号登录
              </Button>
            )}
          </ButtonGroup>
        }
      />

      <Panel
        title="堡垒机统一账号与云端仓库状态"
        description="云端数据按个人账号独立隔离存储在堡垒机 /api/app-data/airsend-diy 中，未登录时所有存档亦完整保存在本机离线库。"
      >
        <DescriptionList
          columns={3}
          items={[
            {
              label: "堡垒机登录状态",
              value: ov?.logged_in && ov.user ? (
                <StatusBadge tone="success">{`已登录：${ov.user.display_name} (@${ov.user.username})`}</StatusBadge>
              ) : (
                <StatusBadge tone="neutral">未登录（本地离线存档模式）</StatusBadge>
              ),
            },
            { label: "当前电脑标识", value: ov?.machine_name ?? "—" },
            {
              label: "最近云端同步版本",
              value: ov?.cloud_version
                ? `v${ov.cloud_version} · ${fmtTime(ov.last_cloud_sync_ms)}`
                : "尚未执行云端同步",
            },
          ]}
        />
        {!ov?.logged_in && (
          <FormSection>
            <FormField label="堡垒机服务地址（默认官方外网 HTTPS）" htmlFor="baolei-hub-url" full>
              <Input
                id="baolei-hub-url"
                value={hubUrl}
                placeholder="https://baolei.zygskins.cn"
                onChange={(e) => setHubUrl(e.target.value)}
              />
            </FormField>
          </FormSection>
        )}
      </Panel>

      <Panel
        title="将当前整套调音与设备参数新建存档"
        description="一次保存：TCL Q95K 10 段 0.1dB 均衡 + QCC3095 电脑声卡调音 + 9.1.4 声道与后置消噪 + 双端同步延迟 + 应用路由 + 电视 eARC 接管策略。"
        actions={
          <ButtonGroup label="JSON导入导出">
            <Button size="sm" variant="outline" onClick={() => void handleCopyJson()}>
              <Copy />
              复制当前配置 JSON
            </Button>
            <Button size="sm" variant="outline" onClick={() => setJsonBoxOpen((x) => !x)}>
              {jsonBoxOpen ? "收起 JSON 导入框" : "粘贴 JSON 导入恢复"}
            </Button>
          </ButtonGroup>
        }
      >
        <FormSection>
          <FormField label="配置存档名称" htmlFor="prof-name">
            <Input
              id="prof-name"
              value={nameDraft}
              placeholder="例如：客厅日常听歌 / 深夜观影静音低音炮"
              onChange={(e) => setNameDraft(e.target.value)}
            />
          </FormField>
          <FormField label="备注说明" htmlFor="prof-note">
            <Input
              id="prof-note"
              value={noteDraft}
              placeholder="记录适用场景、耳机/声卡或音量偏好"
              onChange={(e) => setNoteDraft(e.target.value)}
            />
          </FormField>
        </FormSection>

        <ButtonGroup label="保存配置存档动作">
          <Button variant="outline" disabled={busy} onClick={() => void handleSave(false)}>
            <HardDrive />
            保存到本地配置库
          </Button>
          <Button
            variant="default"
            disabled={busy || !ov?.logged_in}
            disabledReason={!ov?.logged_in ? "请先点击右上角「使用堡垒机账号登录」开启云存储" : undefined}
            onClick={() => void handleSave(true)}
          >
            <Upload />
            保存并上传到堡垒机云端
          </Button>
        </ButtonGroup>

        {jsonBoxOpen && (
          <FormSection>
            <FormField label="粘贴配置存档 JSON 一键导入并立即生效" htmlFor="prof-json-in" full>
              <Textarea
                id="prof-json-in"
                rows={5}
                value={jsonDraft}
                placeholder="在此粘贴导出的 AirSend-DIY 配置 JSON..."
                onChange={(e) => setJsonDraft(e.target.value)}
              />
            </FormField>
            <Button
              size="sm"
              disabled={busy || !jsonDraft.trim()}
              onClick={() =>
                void cloudProfilesApi
                  .importJson(jsonDraft, true)
                  .then(async (next) => {
                    setOv(next);
                    if (props.onProfileApplied) await props.onProfileApplied();
                    notify("已从 JSON 导入存档并实时应用");
                  })
                  .catch((e) => notify(errorText(e, "导入 JSON 失败"), "error"))
              }
            >
              导入并立即恢复此配置
            </Button>
          </FormSection>
        )}
      </Panel>

      <Panel
        title={`我的配置存档列表（共 ${ov?.profiles.length ?? 0} 套）`}
        description="点击「一键恢复应用」可在不断流的情况下毫秒级热切换全套调音与路由设置。"
      >
        {!ov || ov.profiles.length === 0 ? (
          <InlineAlert tone="info" title="暂无保存的配置存档">
            在上方输入名称点击「保存到本地配置库」，或点击右上角「使用堡垒机账号登录」后开启云端多机同步，即可随时备份与一键切换多套调音方案。
          </InlineAlert>
        ) : (
          ov.profiles.map((p) => (
            <InlineAlert
              key={p.id}
              tone={p.synced_to_cloud ? "success" : "info"}
              title={`${p.name}  [${p.synced_to_cloud ? "云端+本地已同步" : "本机存档"}] · 来自 ${p.machine_name} · ${fmtTime(p.updated_unix_ms)}`}
              action={
                <ButtonGroup label={`操作存档 ${p.name}`}>
                  <Button size="sm" variant="default" disabled={busy} onClick={() => void handleApply(p)}>
                    <Check />
                    一键恢复应用
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleSave(Boolean(ov.logged_in), p.id)}
                  >
                    覆盖更新
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void handleCopyJson(p.id)}>
                    <Copy />
                    JSON
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void cloudProfilesApi.deleteProfile(p.id, true).then((next) => {
                        setOv(next);
                        notify(`已删除存档「${p.name}」`);
                      })
                    }
                  >
                    <Trash2 />
                  </Button>
                </ButtonGroup>
              }
            >
              {p.note ? `${p.note} —— ` : ""}
              {summarizeProfile(p)}
            </InlineAlert>
          ))
        )}
      </Panel>
    </>
  );
}
