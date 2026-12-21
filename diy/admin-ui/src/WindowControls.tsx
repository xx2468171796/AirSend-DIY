import { useEffect, useState } from "react";
import { ArrowDownToLine, Maximize2, Minimize2, Minus, X } from "lucide-react";
import { Divider, IconButton } from "@ankotti/admin-ui";
import { desktopWindow, isTauriRuntime } from "./ipc";

const INTERACTIVE_SELECTOR =
  "button, a, input, select, textarea, [role='button'], [role='tab'], [role='menuitem'], [role='combobox'], [role='switch'], [role='slider']";

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void desktopWindow.isMaximized().then(setMaximized).catch(() => {});

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || event.detail > 1) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const header = target.closest("header");
      if (!header || target.closest(INTERACTIVE_SELECTOR)) return;
      void desktopWindow.startDragging();
    };

    const onDoubleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const header = target.closest("header");
      if (!header || target.closest(INTERACTIVE_SELECTOR)) return;
      void desktopWindow.toggleMaximize().then(setMaximized).catch(() => {});
    };

    const onResize = () => {
      void desktopWindow.isMaximized().then(setMaximized).catch(() => {});
    };

    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("dblclick", onDoubleClick);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("dblclick", onDoubleClick);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <>
      <Divider orientation="vertical" flush />
      <IconButton
        size="sm"
        label="隐藏到系统托盘（后台继续推流）"
        icon={<ArrowDownToLine />}
        onClick={() => void desktopWindow.hideToTray()}
      />
      <IconButton
        size="sm"
        label="最小化窗口"
        icon={<Minus />}
        onClick={() => void desktopWindow.minimize()}
      />
      <IconButton
        size="sm"
        label={maximized ? "向下还原窗口" : "最大化窗口"}
        icon={maximized ? <Minimize2 /> : <Maximize2 />}
        onClick={() => {
          void desktopWindow.toggleMaximize().then(setMaximized);
        }}
      />
      <IconButton
        size="sm"
        variant="danger"
        label="退出软件（停止推流并还原电脑声卡与电视）"
        icon={<X />}
        onClick={() => void desktopWindow.quitApp()}
      />
    </>
  );
}
