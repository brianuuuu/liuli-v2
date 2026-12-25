import { Alert, Button, Input, Popconfirm, Space, Table } from "antd";
import { useState } from "react";
import { bindHotwordTag, restoreHotwordTag, unbindHotwordTag } from "../../api/marketRadar";
import { bindStockTag, restoreStockTag, unbindStockTag } from "../../api/stockAnalysis";
import { bindTrackTag, restoreTrackTag, unbindTrackTag } from "../../api/trackDiscovery";
import { isActiveBinding } from "./tagBindings";
import type { TagBinding, TagKind } from "../../types/api";
import { showTagError, TagIdentities } from "./TagIdentities";

const sourceLabels: Record<string, string> = { system: "系统", manual: "手动", ai: "AI 推荐" };

const operations = {
  stock: { bind: bindStockTag, restore: restoreStockTag, unbind: unbindStockTag },
  track: { bind: bindTrackTag, restore: restoreTrackTag, unbind: unbindTrackTag },
  hotword: { bind: bindHotwordTag, restore: restoreHotwordTag, unbind: unbindHotwordTag }
};

type Props = {
  kind: TagKind;
  ownerId: number;
  bindings: TagBinding[];
  loading: boolean;
  error: unknown;
  onChange: () => Promise<void>;
};

export function TagBindingsPanel({ kind, ownerId, bindings, loading, error, onChange }: Props) {
  const api = operations[kind];
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(row?: TagBinding) {
    if (busy) return;
    setBusy(true);
    try {
      if (row?.status === "active") {
        await api.unbind(row.id);
      } else if (row) {
        await api.restore(ownerId, row.id);
      } else {
        await api.bind(ownerId, { name: name.trim() });
        setName("");
      }
      await onChange();
    } catch (error) {
      showTagError(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Space orientation="vertical" style={{ width: "100%" }}>
      <Space.Compact>
        <Input placeholder="标签名称" value={name} maxLength={128} disabled={busy}
          onChange={(event) => setName(event.target.value)} onPressEnter={() => name.trim() && void save()} />
        <Button type="primary" disabled={busy || !name.trim()} onClick={() => void save()}>添加标签</Button>
      </Space.Compact>
      {error ? <Alert type="error" title="标签关系加载失败" action={<Button onClick={onChange}>重试</Button>} /> : null}
      <Table<TagBinding>
        rowKey="id" size="small" pagination={false} scroll={{ x: 660 }}
        loading={loading || busy} dataSource={bindings}
        columns={[
          { title: "标签 ID", dataIndex: ["tag", "id"], width: 84 },
          { title: "标签", render: (_, row) => row.tag.name },
          { title: "身份", render: (_, row) => <TagIdentities types={row.tag.types} /> },
          { title: "来源", dataIndex: "source", render: (value) => sourceLabels[value] || value || "-" },
          { title: "状态", render: (_, row) => row.status !== "active" ? "已解除" : isActiveBinding(row) ? "已关联" : "全局停用" },
          { title: "更新", render: (_, row) => row.updated_at?.replace("T", " ").slice(0, 16) || "-" },
          { title: "操作", render: (_, row) => row.status === "active" ? (
            <Popconfirm title={"解除「" + row.tag.name + "」与当前对象的关系？"} onConfirm={() => save(row)}>
              <Button size="small" danger>解除</Button>
            </Popconfirm>
          ) : <Button size="small" onClick={() => void save(row)}>恢复</Button> }
        ]}
      />
    </Space>
  );
}
