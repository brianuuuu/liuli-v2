import { isActiveBinding, preferredTag, tagIdentitySummary } from "../../../components/common/tagBindings";
import { TagBindingsPanel } from "../../../components/common/TagBindingsPanel";
import { showTagError, TagIdentities, TagIdentityDots } from "../../../components/common/TagIdentities";
import { Button, Form, Input, Modal, Popconfirm, Select, Skeleton, Space, Table, Tooltip, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { createHotword, listHotwordTagBindings, listHotwords, updateHotword, type RankingWindow } from "../../../api/marketRadar";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { DataPanel } from "../../../components/common/DataPanel";
import { StatusTag } from "../../../components/common/StatusTag";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { Hotword } from "../../../types/api";
import { formatTime } from "./shared";
import { TagTrendDrawer } from "./TagTrendDrawer";

type HotwordFormValues = {
  name: string;
  description?: string;
  status: string;
};

const hotwordStatusOptions = [
  { value: "active", label: "启用" },
  { value: "candidate", label: "候选" },
  { value: "archived", label: "停用" }
];

const HOTWORD_TREND_WINDOW: RankingWindow = "24h";

function HotwordStatusTag({ status }: { status?: string }) {
  const label = hotwordStatusOptions.find((item) => item.value === status)?.label || status || "-";
  return <StatusTag status={status} label={label} />;
}

// 从控制台直接跳转时，目标可能不在当前分页。
function LinkedHotwordBindings({ id }: { id: number }) {
  const rows = useAsyncData(useCallback(() => listHotwordTagBindings(id), [id]), []);
  return <TagBindingsPanel kind="hotword" ownerId={id} bindings={rows.data}
    loading={rows.loading} error={rows.error} onChange={rows.refresh} />;
}

export function TagsSection() {
  const [statusFilter, setStatusFilter] = useState<string | undefined>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const hotwords = useAsyncData(
    useCallback(
      async () => listHotwords(statusFilter, { q: searchQuery.trim() || undefined, limit: pageSize, offset: (page - 1) * pageSize }),
      [page, pageSize, searchQuery, statusFilter]
    ),
    { items: [], total: 0, limit: 20, offset: 0, has_more: false }
  );
  const [selected, setSelected] = useState<Hotword | null>(null);
  const [params, setParams] = useSearchParams();
  const [managing, setManaging] = useState<Pick<Hotword, "id" | "name"> | null>(() => {
    const id = Number(params.get("hotword"));
    return id > 0 ? { id, name: params.get("name") || "#" + id } : null;
  });
  const [trendId, setTrendId] = useState<number>();
  const active = selected?.tags.filter(isActiveBinding).map((item) => item.tag) ?? [];
  const trendTag = active.find((tag) => tag.id === trendId) ?? preferredTag(active, selected?.name);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Hotword | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<HotwordFormValues>();

  useEffect(() => {
    setPage(1);
  }, [searchQuery, statusFilter]);

  const rows = hotwords.data.items;
  const managedRow = rows.find((row) => row.id === managing?.id);
  const statusButtons = [{ value: undefined, label: "全部" }, ...hotwordStatusOptions];

  function closeBindings() {
    setManaging(null);
    if (params.has("hotword")) {
      const next = new URLSearchParams(params);
      next.delete("hotword");
      next.delete("name");
      setParams(next, { replace: true });
    }
  }

  function openForm(record: Hotword | null = null) {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue({
      name: record?.name ?? "",
      description: record?.description ?? "",
      status: record?.status === "disabled" ? "archived" : record?.status ?? "active"
    });
    setFormOpen(true);
  }

  async function refreshAfterSave(status: string) {
    if (statusFilter && statusFilter !== status && rows.length === 1 && page > 1) setPage(page - 1);
    else await hotwords.refresh();
  }

  async function submit() {
    if (saving) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      const payload = { ...values, name: values.name.trim(), description: values.description?.trim() || null };
      const saved = editing ? await updateHotword(editing.id, payload) : await createHotword(payload);
      if ("reused" in saved && saved.reused) {
        openForm(saved);
        message.info("同名热词已存在，已打开编辑");
        return;
      }
      setFormOpen(false);
      message.success("市场热词已保存");
      await refreshAfterSave(saved.status);
    } catch (error) {
      showTagError(error);
    } finally {
      setSaving(false);
    }
  }

  async function toggle(record: Hotword) {
    if (saving) return;
    setSaving(true);
    try {
      const status = record.status === "active" ? "archived" : "active";
      await updateHotword(record.id, { status });
      message.success(status === "active" ? "市场热词已启用" : "市场热词已停用");
      await refreshAfterSave(status);
    } catch (error) {
      showTagError(error);
    } finally {
      setSaving(false);
    }
  }

  const columns: ColumnsType<Hotword> = [
    { title: "名称", dataIndex: "name" },
    { title: "标签词", render: (_, record) => {
      const bound = record.tags.filter((item) => item.status === "active");
      return bound.length ? <div className="hotword-tags">{bound.map(({ tag }) => {
        const disabled = tag.status !== "active";
        const identity = tagIdentitySummary(tag.types);
        return (
          <Tooltip key={tag.id} title={disabled ? `${identity}（全局停用）` : identity} mouseEnterDelay={0.12}>
            <span className={disabled ? "hotword-tag is-disabled" : "hotword-tag"}>
              <TagIdentityDots types={tag.types} />
              <span>{tag.name}{disabled ? "（停用）" : ""}</span>
            </span>
          </Tooltip>
        );
      })}</div> : "-";
    } },
    { title: "状态", dataIndex: "status", width: 100, render: (value) => <HotwordStatusTag status={value} /> },
    { title: "更新", dataIndex: "updated_at", width: 160, render: formatTime },
    {
      title: "操作",
      width: 266,
      render: (_, record) => (
        <Space>
          <Button size="small" onClick={() => { setTrendId(undefined); setSelected(record); }}>趋势</Button>
          <Button size="small" onClick={() => setManaging(record)}>标签关系</Button>
          <Button size="small" onClick={() => openForm(record)}>编辑</Button>
          <Popconfirm title={`${record.status === "active" ? "停用" : "启用"}热词「${record.name}」？`} onConfirm={() => toggle(record)}>
            <Button size="small" disabled={saving} danger={record.status === "active"}>
              {record.status === "active" ? "停用" : "启用"}
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ];

  return (
    <>
      <DataPanel
        toolbar={
          <>
            <Space size={4} className="toolbar-status-buttons">
              {statusButtons.map((item) => (
                <Button
                  key={item.value || "all"}
                  size="small"
                  className={statusFilter === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setStatusFilter(item.value)}
                >
                  {item.label}
                </Button>
              ))}
            </Space>
            <Input.Search
              placeholder="搜索热词名称..."
              allowClear
              size="small"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onSearch={setSearchQuery}
              style={{ width: 180, marginLeft: 10 }}
            />
            <div className="data-panel-toolbar-spacer" />
            <Button size="small" type="primary" onClick={() => openForm()}>新增市场热词</Button>
          </>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={hotwords.loading}
          dataSource={rows}
          columns={columns}
          pagination={{
            current: page,
            pageSize,
            total: hotwords.data.total,
            showSizeChanger: true,
            pageSizeOptions: [20, 50, 100],
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPageSize !== pageSize ? 1 : nextPage);
              setPageSize(nextPageSize);
            }
          }}
          locale={{ emptyText: <EmptyAction description="暂无标签" /> }}
        />
      </DataPanel>

      <Modal title={editing ? "编辑市场热词" : "新增市场热词"} open={formOpen} onCancel={() => setFormOpen(false)}
        confirmLoading={saving} onOk={submit} destroyOnHidden forceRender width={480}>
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="name" label="市场热词名称" rules={[{ required: true, whitespace: true, message: "请输入市场热词名称" }]}>
            <Input maxLength={128} />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item name="status" label="状态" rules={[{ required: true, message: "请选择状态" }]}>
            <Select options={editing ? hotwordStatusOptions : hotwordStatusOptions.filter((item) => item.value !== "candidate")} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal open={Boolean(managing)} title={managing && managing.name + " · 标签关系"} footer={null}
        onCancel={closeBindings} destroyOnHidden width={800}>
        {managedRow ? (
          <TagBindingsPanel key={managedRow.id} kind="hotword" ownerId={managedRow.id} bindings={managedRow.tags}
            loading={hotwords.loading} error={hotwords.error} onChange={hotwords.refresh} />
        ) : hotwords.loading ? <Skeleton active paragraph={{ rows: 2 }} /> : managing && (
          <LinkedHotwordBindings key={managing.id} id={managing.id} />
        )}
      </Modal>
      <TagTrendDrawer
        open={Boolean(selected)}
        title={selected && selected.name !== trendTag?.name ? selected.name : "热度趋势"}
        tagId={trendTag?.id ?? null}
        rankingType="hotword"
        typeTag={trendTag && <Space wrap>
          {active.length === 1 ? <span>{trendTag.name}</span> : <Select size="small" value={trendTag.id} onChange={setTrendId} style={{ minWidth: 120 }}
            options={active.map((tag) => ({ value: tag.id, label: tag.name }))} />}
          <TagIdentities types={trendTag.types} />
        </Space>}
        defaultWindow={HOTWORD_TREND_WINDOW}
        onClose={() => setSelected(null)}
      />
    </>
  );
}

