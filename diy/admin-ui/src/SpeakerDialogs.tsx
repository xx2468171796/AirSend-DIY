import { useEffect, useState } from "react";
import {
  Choice,
  FormDialog,
  FormField,
  FormFieldErrors,
  FormSection,
  Input,
} from "@ankotti/admin-ui";

export function ManualDeviceDialog(props: {
  open: boolean;
  onClose: () => void;
  onAdd: (ip: string, port: number | null, name: string | null) => Promise<void>;
}) {
  const [manualIp, setManualIp] = useState("");
  const [manualName, setManualName] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async () => {
    const raw = manualIp.trim();
    if (!raw) {
      throw new FormFieldErrors({ "manual-ip": "请输入音箱局域网 IP，例如 192.168.5.109" });
    }
    const [hostPart, portPart] = raw.split(":");
    const ip = (hostPart ?? "").trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      throw new FormFieldErrors({
        "manual-ip": "IP 格式不正确，请输入标准 IPv4 地址（如 192.168.5.109 或 192.168.5.109:7000）",
      });
    }
    const parsedPort = portPart ? Number(portPart) : null;
    if (parsedPort !== null && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
      throw new FormFieldErrors({ "manual-ip": "端口号需在 1 到 65535 之间，默认可留空使用 7000" });
    }
    setBusy(true);
    try {
      await props.onAdd(ip, parsedPort, manualName.trim() || null);
      setManualIp("");
      setManualName("");
      props.onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={props.open}
      title="按 IP 手动添加音箱或回音壁"
      description="适用于跨 VLAN 网段或路由器关闭了 mDNS 组播转发的场景，默认探测 AirPlay 2 端口 7000。"
      busy={busy}
      dirty={Boolean(manualIp.trim() || manualName.trim())}
      submitLabel="探测并添加"
      onClose={props.onClose}
      onSubmit={handleSubmit}
    >
      <FormSection>
        <FormField
          label="回音壁 IP 地址（可选附带端口）"
          htmlFor="manual-ip"
          required
          hint="例如 192.168.5.109 或 192.168.5.109:7000"
        >
          <Input
            id="manual-ip"
            placeholder="192.168.5.109"
            value={manualIp}
            onChange={(e) => setManualIp(e.target.value)}
          />
        </FormField>
        <FormField
          label="设备备注名称"
          htmlFor="manual-name"
          optional
          hint="留空时将自动读取回音壁返回的设备名称"
        >
          <Input
            id="manual-name"
            placeholder="例如 客厅 TCL Q95K"
            value={manualName}
            onChange={(e) => setManualName(e.target.value)}
          />
        </FormField>
      </FormSection>
    </FormDialog>
  );
}

export function GroupStreamDialog(props: {
  open: boolean;
  options: readonly { value: string; label: string }[];
  onClose: () => void;
  onStart: (firstId: string, secondId: string) => Promise<void>;
}) {
  const [first, setFirst] = useState(props.options[0]?.value ?? "");
  const [second, setSecond] = useState(props.options[1]?.value ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setFirst(props.options[0]?.value ?? "");
    setSecond(props.options[1]?.value ?? "");
  }, [props.open, props.options]);

  const handleSubmit = async () => {
    if (!first || !second || first === second) {
      throw new FormFieldErrors({
        "group-second": "请选择两台不同的 AirPlay 2 音箱组成同步组群",
      });
    }
    setBusy(true);
    try {
      await props.onStart(first, second);
      props.onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={props.open}
      title="组建双音箱 PTP 同步组群"
      description="同时向两台支持 IEEE 1588 PTP 硬件时钟的 AirPlay 2 音箱对齐推流，任一成员离线时自动停止组群。"
      busy={busy}
      dirty={Boolean(first && second)}
      submitLabel="启动双音箱同步推流"
      onClose={props.onClose}
      onSubmit={handleSubmit}
    >
      <FormSection>
        <FormField label="主音箱" htmlFor="group-first" required>
          <Choice label="主音箱" value={first} onChange={setFirst} options={props.options} />
        </FormField>
        <FormField label="副音箱" htmlFor="group-second" required>
          <Choice label="副音箱" value={second} onChange={setSecond} options={props.options} />
        </FormField>
      </FormSection>
    </FormDialog>
  );
}
