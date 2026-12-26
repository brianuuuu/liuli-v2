import type { MarketTag } from "../../../types/api";
import {
  filterConsoleTags,
  tagSourceLabel,
  type ConsoleTagIdentityFilter,
  type ConsoleTagStatusFilter
} from "../../../components/common/tagBindings";
import { showTagError, TagOwners } from "../../../components/common/TagIdentities";
import { Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tooltip, message } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  disableMarketTag,
  listMarketTags,
  updateMarketTag
} from "../../../api/marketRadar";
import { DataPanel } from "../../../components/common/DataPanel";
import { useAsyncData } from "../../../hooks/useAsyncData";

type TagFormValues = {
  name: string;
};

const identityButtons: { value?: ConsoleTagIdentityFilter; label: string }[] = [
  { value: undefined, label: "全部" },
  { value: "stock", label: "标的" },
  { value: "track", label: "赛道" },
  { value: "hotword", label: "市场热词" },
  { value: "shared", label: "跨类共享" },
  { value: "unowned", label: "无归属" }
];

const stockBlockTip = "含标的归属，请在标的详情中解除后再操作";

export function TagsSection() {
  const tags = useAsyncData(useCallback(listMarketTags, []), []);
  const [form] = Form.useForm<TagFormValues>();
  const [editing, setEditing] = useState<MarketTag | null>(null);
  const [saving, setSaving] = useState(false);
  const [identityFilter, setIdentityFilter] = useState<ConsoleTagIdentityFilter>();
  const [statusFilter, setStatusFilter] = useState<ConsoleTagStatusFilter>();
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const filteredTags = useMemo(
    () => filterConsoleTags(tags.data, { identity: identityFilter, status: statusFilter, query: searchQuery }),
    [tags.data, identityFilter, statusFilter, searchQuery]
  );

  useEffect(() => {
    setPage(1);
  }, [identityFilter, statusFilter, searchQuery]);

  const currentPage = Math.min(page, Math.max(1, Math.ceil(filteredTags.length / pageSize)));

  function openEdit(record: MarketTag) {
    form.resetFields();
    form.setFieldsValue({ name: record.name });
    setEditing(record);
  }

  async function submit() {
    if (!editing || saving) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      await updateMarketTag(editing.id, { name: values.name.trim() });
      message.success("标签已更名");
      setEditing(null);
      await tags.refresh();
    } catch (error) {
      showTagError(error);
    } finally {
      setSaving(false);
    }
  }

  async function toggle(record: MarketTag) {
    if (saving) return;
    setSaving(true);
    try {
      if (record.status === "active") await disableMarketTag(record.id);
      else await updateMarketTag(record.id, { status: "active" });
      message.success(record.status === "active" ? "标签已停用" : "标签已启用");
      await tags.refresh();
    } catch (error) {
      showTagError(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DataPanel
        toolbar={
          <>
            <Space size={4} className="toolbar-status-buttons">
              {identityButtons.map((item) => (
                <Button
                  key={item.value || "all"}
                  size="small"
                  className={identityFilter === item.value ? "toolbar-filter-button active" : "toolbar-filter-button"}
                  onClick={() => setIdentityFilter(item.value)}
                >
                  {item.label}
                </Button>
              ))}
            </Space>
            <span className="data-panel-toolbar-divider" aria-hidden="true" />
            <Select
              allowClear
              size="small"
              placeholder="全部状态"
              value={statusFilter}
              style={{ width: 96 }}
              onChange={setStatusFilter}
              options={[
                { value: "active", label: "启用" },
                { value: "inactive", label: "停用" }
              ]}
            />
            <Input.Search
              allowClear
              size="small"
              placeholder="搜索名称 / ID / 归属..."
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onSearch={setSearchQuery}
              style={{ width: 210 }}
            />
            <div className="data-panel-toolbar-spacer" />
            <span className="console-tags-toolbar-count">共 {filteredTags.length} 个</span>
          </>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={tags.loading}
          dataSource={filteredTags}
          scroll={{ x: 760 }}
          pagination={{
            current: currentPage,
            pageSize,
            showSizeChanger: true,
            pageSizeOptions: [20, 50, 100],
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPageSize !== pageSize ? 1 : nextPage);
              setPageSize(nextPageSize);
            }
          }}
          columns={[
            { title: "ID", dataIndex: "id", width: 72 },
            { title: "名称", dataIndex: "name", width: 180, ellipsis: true },
            { title: "归属对象", render: (_, record) => <TagOwners owners={record.owners} /> },
            { title: "来源", dataIndex: "source", width: 96, render: (value) => tagSourceLabel(value) },
            {
              title: "全局状态",
              width: 96,
              render: (_, record) => (
                <span className={record.status === "active" ? "tag-global-status is-active" : "tag-global-status is-disabled"}>
                  <i className="tag-global-status-dot" aria-hidden="true" />
                  {record.status === "active" ? "启用" : "停用"}
                </span>
              )
            },
            {
              title: "操作",
              width: 136,
              render: (_, record) => {
                const stockOwned = record.types.includes("stock");
                const isActive = record.status === "active";
                const disableBlocked = isActive && stockOwned;
                return (
                  <Space size={6}>
                    <Tooltip title={stockOwned ? stockBlockTip : undefined}>
                      <span>
                        <Button size="small" disabled={stockOwned || saving} onClick={() => openEdit(record)}>更名</Button>
                      </span>
                    </Tooltip>
                    <Tooltip title={disableBlocked ? stockBlockTip : undefined}>
                      <span>
                        <Popconfirm
                          disabled={disableBlocked || saving}
                          title={isActive ? "全局停用这个标签？" : "全局启用这个标签？"}
                          description={<TagOwners owners={record.owners} showKind />}
                          onConfirm={() => toggle(record)}
                        >
                          <Button size="small" danger={isActive} disabled={disableBlocked || saving}>
                            {isActive ? "停用" : "启用"}
                          </Button>
                        </Popconfirm>
                      </span>
                    </Tooltip>
                  </Space>
                );
              }
            }
          ]}
        />
      </DataPanel>

      <Modal
        title="全局更名"
        open={Boolean(editing)}
        confirmLoading={saving}
        onCancel={() => !saving && setEditing(null)}
        onOk={submit}
        forceRender
      >
        <Form form={form} layout="vertical">
          <Form.Item label="影响范围"><TagOwners owners={editing?.owners} showKind /></Form.Item>
          <Form.Item name="name" label="标签名称" rules={[{ required: true, whitespace: true, message: "请输入标签名称" }]}>
            <Input maxLength={128} onPressEnter={() => void submit()} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
