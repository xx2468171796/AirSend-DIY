import { useMemo, useState } from "react";
import { Check, MinusCircle, Plus } from "lucide-react";
import {
  Button,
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
  windowTitle: string;
  pid: number | null;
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
        windowTitle: app.window_title || app.exe_path,
        pid: app.pid,
        activeAudio: app.active_audio,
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
          displayName: item.label || item.exe_name,
          windowTitle: "已保存规则（当前未检测到运行窗口）",
          pid: null,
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
          displayName: item.label || item.exe_name,
          windowTitle: "已保存规则（当前未检测到运行窗口）",
          pid: null,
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
        row.windowTitle.toLowerCase().includes(kw);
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
    const entry: AppTarget = { exe_name: row.exeName, label: row.displayName };
    await props.onSaveRouting({
      ...props.routing,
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
    await updateAppMembership({ exeName, displayName: customLabel.trim() || exeName }, customListKind);
    setCustomExe("");
    setCustomLabel("");
    props.onCloseAdd();
    notify(`已将 ${exeName} 加入${customListKind === "selected" ? "专属混音名单" : "打扰排除名单"}`);
  };

  const appColumns: Column<AppRow>[] = [
    {
      key: "app",
      title: "软件进程",
      maxWidth: 300,
      render: (r) => (
        <CellText
          primary={<strong>{r.displayName}</strong>}
          secondary={`${r.exeName}${r.pid ? ` · PID ${r.pid}` : ""} · ${r.windowTitle}`}
          secondaryTitle={r.windowTitle}
        />
      ),
    },
    {
      key: "audio",
      title: "发声状态",
      width: 120,
      render: (r) =>
        r.activeAudio ? (
          <StatusBadge tone="success">正在发声</StatusBadge>
        ) : r.pid ? (
          <StatusBadge tone="neutral">后台运行</StatusBadge>
        ) : (
          <StatusBadge tone="warning">未启动</StatusBadge>
        ),
    },
    {
      key: "rule",
      title: "当前分流归属",
      width: 150,
      render: (r) => {
        if (r.inSelected) return <StatusBadge tone="info">已选入混音名单</StatusBadge>;
        if (r.inExcluded) return <StatusBadge tone="warning">已加入排除名单</StatusBadge>;
        return <StatusBadge tone="neutral">跟随整机默认</StatusBadge>;
      },
    },
    {
      key: "actions",
      title: "操作",
      kind: "actions",
      width: 260,
      render: (r) => (
        <RowActionBar
          label={`${r.displayName}的分流操作`}
          actions={[
            {
              key: "select",
              label: r.inSelected ? "已在混音名单" : "选入混音",
              icon: <Check />,
              disabled: r.inSelected,
              onSelect: () => void updateAppMembership(r, "selected"),
            },
            {
              key: "exclude",
              label: r.inExcluded ? "已在排除名单" : "加入排除",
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
      ),
    },
  ];

  return (
    <>
      <ResourcePanel
        title="运行中的音频软件与分流规则"
        count={filteredApps.length}
        unit="个"
        description="自动识别当前拥有活动音频会话（IAudioSessionControl2）的进程并置顶标注「正在发声」。"
        actions={
          <Button size="sm" onClick={props.onOpenAdd}>
            <Plus />
            添加进程名
          </Button>
        }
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
            placeholder="搜索 QQMusic.exe、浏览器或窗口标题"
          >
            <Choice
              label="进程筛选"
              value={ruleFilter}
              onChange={(v) => {
                setRuleFilter(v);
                pagedApps.setPage(1);
              }}
              options={[
                { value: "all", label: "进程：全部" },
                { value: "active", label: "正在发声" },
                { value: "selected", label: "已选入混音名单" },
                { value: "excluded", label: "已加入排除名单" },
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
        description="支持预先填入尚未启动的播放器或游戏进程名（按可执行文件名不区分大小写匹配，含子进程树）。"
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
          <FormField label="显示备注名" htmlFor="custom-label" optional>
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
                { value: "selected", label: "专属混音名单（仅已选软件模式使用）" },
                { value: "excluded", label: "打扰排除名单（排除打扰软件模式使用）" },
              ]}
            />
          </FormField>
        </FormSection>
      </FormDialog>
    </>
  );
}
