import { useMemo, useState } from "react";
import { Check, MinusCircle, Play } from "lucide-react";
import {
  CellText,
  Choice,
  DataTable,
  FormDialog,
  FormField,
  FormFieldErrors,
  FormSection,
  Input,
  QueryBar,
  ResourcePanel,
  RowActionBar,
  StatusBadge,
  useLocalPagination,
  useNotify,
  type Column,
} from "@ankotti/admin-ui";
import type { AppTarget, DiyRoutingConfig, RunningAudioApp } from "./types";

interface AppRow {
  exeName: string;
  displayName: string;
  exePath: string;
  isRunning: boolean;
  activeAudio: boolean;
  inSelected: boolean;
  inExcluded: boolean;
}

const norm = (s: string) => s.trim().toLowerCase();

export function AudioAppsPanel(props: {
  routing: DiyRoutingConfig;
  runningApps: RunningAudioApp[];
  addOpen: boolean;
  onOpenAdd: () => void;
  onCloseAdd: () => void;
  onSaveRouting: (next: DiyRoutingConfig) => Promise<void>;
  onSoloSingleApp: (app: AppTarget) => Promise<void>;
}) {
  const notify = useNotify();
  const [appQueryDraft, setAppQueryDraft] = useState("");
  const [appQuery, setAppQuery] = useState("");
  const [ruleFilter, setRuleFilter] = useState("all");

  const [customExe, setCustomExe] = useState("");
  const [customLabel, setCustomLabel] = useState("");
  const [customListKind, setCustomListKind] = useState<"selected" | "excluded">("selected");

  const mergedAppRows = useMemo<AppRow[]>(() => {
    const map = new Map<string, AppRow>();
    for (const app of props.runningApps) {
      const key = norm(app.exe_name);
      map.set(key, {
        exeName: app.exe_name,
        displayName: app.display_name || app.exe_name,
        exePath: app.path || app.exe_name,
        isRunning: true,
        activeAudio: app.is_playing,
        inSelected: false,
        inExcluded: false,
      });
    }
    for (const item of props.routing.selected_apps) {
      const key = norm(item.exe_name);
      const existing = map.get(key);
      if (existing) existing.inSelected = true;
      else {
        map.set(key, {
          exeName: item.exe_name,
          displayName: item.display_name || item.exe_name,
          exePath: item.last_path || "已保存规则（软件启动发声后自动捕获）",
          isRunning: false,
          activeAudio: false,
          inSelected: true,
          inExcluded: false,
        });
      }
    }
    for (const item of props.routing.excluded_apps) {
      const key = norm(item.exe_name);
      const existing = map.get(key);
      if (existing) existing.inExcluded = true;
      else {
        map.set(key, {
          exeName: item.exe_name,
          displayName: item.display_name || item.exe_name,
          exePath: item.last_path || "已保存排除规则",
          isRunning: false,
          activeAudio: false,
          inSelected: false,
          inExcluded: true,
        });
      }
    }
    return [...map.values()].sort((a, b) => {
      if (a.activeAudio !== b.activeAudio) return Number(b.activeAudio) - Number(a.activeAudio);
      if (a.inSelected !== b.inSelected) return Number(b.inSelected) - Number(a.inSelected);
      return a.displayName.localeCompare(b.displayName);
    });
  }, [props.runningApps, props.routing]);

  const filteredApps = useMemo(() => {
    const kw = appQuery.trim().toLowerCase();
    return mergedAppRows.filter((row) => {
      const hitKw =
        !kw ||
        row.displayName.toLowerCase().includes(kw) ||
        row.exeName.toLowerCase().includes(kw) ||
        row.exePath.toLowerCase().includes(kw);
      const hitRule =
        ruleFilter === "all" ||
        (ruleFilter === "active" && row.activeAudio) ||
        (ruleFilter === "selected" && row.inSelected) ||
        (ruleFilter === "excluded" && row.inExcluded);
      return hitKw && hitRule;
    });
  }, [mergedAppRows, appQuery, ruleFilter]);

  const pagedApps = useLocalPagination(filteredApps, { pageSize: 8 });

  const updateAppMembership = async (
    row: { exeName: string; displayName: string },
    target: "selected" | "excluded" | "clear",
  ) => {
    const key = norm(row.exeName);
    const keepOther = (list: AppTarget[]) => list.filter((x) => norm(x.exe_name) !== key);
    const entry: AppTarget = { exe_name: row.exeName, display_name: row.displayName };
    await props.onSaveRouting({
      ...props.routing,
      mode: target === "selected" ? "selected_apps" : target === "excluded" ? "exclude_apps" : props.routing.mode,
      selected_apps:
        target === "selected"
          ? [...keepOther(props.routing.selected_apps), entry]
          : keepOther(props.routing.selected_apps),
      excluded_apps:
        target === "excluded"
          ? [...keepOther(props.routing.excluded_apps), entry]
          : keepOther(props.routing.excluded_apps),
    });
  };

  const submitCustomExe = async () => {
    const raw = customExe.trim();
    if (!raw) {
      throw new FormFieldErrors({
        "custom-exe": "请输入可执行文件名，例如 QQMusic.exe 或 CloudMusic.exe",
      });
    }
    const exeName = raw.toLowerCase().endsWith(".exe") ? raw : `${raw}.exe`;
    await updateAppMembership(
      { exeName, displayName: customLabel.trim() || exeName.replace(/\.exe$/i, "") },
      customListKind,
    );
    setCustomExe("");
    setCustomLabel("");
    props.onCloseAdd();
    notify(`已将 ${exeName} 加入${customListKind === "selected" ? "单独/混音播放名单" : "打扰排除名单"}`);
  };

  const appColumns: Column<AppRow>[] = [
    {
      key: "app",
      title: "软件进程",
      maxWidth: 280,
      render: (r) => (
        <CellText
          primary={<strong>{r.displayName}</strong>}
          secondary={`${r.exeName} · ${r.exePath}`}
          secondaryTitle={r.exePath}
        />
      ),
    },
    {
      key: "audio",
      title: "当前状态",
      width: 120,
      render: (r) =>
        r.activeAudio ? (
          <StatusBadge tone="success">正在发声</StatusBadge>
        ) : r.isRunning ? (
          <StatusBadge tone="neutral">运行待命</StatusBadge>
        ) : (
          <StatusBadge tone="warning">未启动</StatusBadge>
        ),
    },
    {
      key: "rule",
      title: "分流归属",
      width: 145,
      render: (r) => {
        if (r.inSelected) return <StatusBadge tone="info">在播放名单</StatusBadge>;
        if (r.inExcluded) return <StatusBadge tone="warning">在排除名单</StatusBadge>;
        return <StatusBadge tone="neutral">跟随整机默认</StatusBadge>;
      },
    },
    {
      key: "actions",
      title: "操作",
      kind: "actions",
      width: 300,
      render: (r) => {
        const isOnlyThis =
          props.routing.mode === "selected_apps" &&
          props.routing.selected_apps.length === 1 &&
          r.inSelected;
        return (
          <RowActionBar
            label={`${r.displayName}的分流操作`}
            actions={[
              {
                key: "solo",
                label: isOnlyThis ? "正在单独播放" : "单独只播它",
                icon: <Play />,
                disabled: isOnlyThis,
                onSelect: () =>
                  void props.onSoloSingleApp({
                    exe_name: r.exeName,
                    display_name: r.displayName,
                  }),
              },
              {
                key: "select",
                label: r.inSelected ? "已加入混音" : "加入混音",
                icon: <Check />,
                disabled: r.inSelected,
                onSelect: () => void updateAppMembership(r, "selected"),
              },
              {
                key: "exclude",
                label: r.inExcluded ? "已排除" : "排除此软件",
                icon: <MinusCircle />,
                disabled: r.inExcluded,
                onSelect: () => void updateAppMembership(r, "excluded"),
              },
              ...(r.inSelected || r.inExcluded
                ? [
                    {
                      key: "clear",
                      label: "移出名单",
                      destructive: true,
                      onSelect: () => void updateAppMembership(r, "clear"),
                    },
                  ]
                : []),
            ]}
          />
        );
      },
    },
  ];

  return (
    <>
      <ResourcePanel
        title="发声软件列表（点击「单独只播它」即可一键独播该软件）"
        count={filteredApps.length}
        unit="个"
        description="已彻底修复 Windows 会话静音导致单软件抓音无声的问题：抓取指定软件全进程树音频，同时电脑其他软件互不干扰。"
        filters={
          <QueryBar
            value={appQueryDraft}
            onChange={(v) => {
              setAppQueryDraft(v);
              setAppQuery(v);
              pagedApps.setPage(1);
            }}
            onSearch={() => {
              setAppQuery(appQueryDraft);
              pagedApps.setPage(1);
            }}
            onReset={() => {
              setAppQueryDraft("");
              setAppQuery("");
              setRuleFilter("all");
              pagedApps.setPage(1);
            }}
            placeholder="搜索 QQ 音乐、Chrome、PotPlayer 或 .exe 名称"
          >
            <Choice
              label="进程筛选"
              value={ruleFilter}
              onChange={(v) => {
                setRuleFilter(v);
                pagedApps.setPage(1);
              }}
              options={[
                { value: "all", label: "范围：全部软件" },
                { value: "active", label: "正在发声中" },
                { value: "selected", label: "在单独/混音名单" },
                { value: "excluded", label: "在打扰排除名单" },
              ]}
            />
          </QueryBar>
        }
      >
        <DataTable
          caption="音频软件与分流规则表"
          rows={pagedApps.pageRows}
          rowKey={(r) => r.exeName.toLowerCase()}
          columns={appColumns}
          rowHeight="medium"
          pagination={pagedApps.pagination}
        />
      </ResourcePanel>

      <FormDialog
        open={props.addOpen}
        title="添加自定义软件进程 (.exe)"
        description="支持预先填入尚未启动的音乐播放器、浏览器或游戏进程名（自动匹配主进程及全部音频子进程）。"
        dirty={Boolean(customExe.trim())}
        submitLabel="保存到名单"
        onClose={props.onCloseAdd}
        onSubmit={submitCustomExe}
      >
        <FormSection>
          <FormField
            label="可执行文件名 (.exe)"
            htmlFor="custom-exe"
            required
            hint="例如 QQMusic.exe、CloudMusic.exe、foobar2000.exe、WeChat.exe"
          >
            <Input
              id="custom-exe"
              placeholder="QQMusic.exe"
              value={customExe}
              onChange={(e) => setCustomExe(e.target.value)}
            />
          </FormField>
          <FormField label="显示名称" htmlFor="custom-label" optional>
            <Input
              id="custom-label"
              placeholder="例如 网易云音乐"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
            />
          </FormField>
          <FormField label="加入目标名单" htmlFor="custom-list-kind">
            <Choice
              label="加入目标名单"
              value={customListKind}
              onChange={(v) => setCustomListKind(v as "selected" | "excluded")}
              options={[
                { value: "selected", label: "单独 / 混音播放名单（只播已选软件模式）" },
                { value: "excluded", label: "打扰排除名单（排除打扰软件模式）" },
              ]}
            />
          </FormField>
        </FormSection>
      </FormDialog>
    </>
  );
}
