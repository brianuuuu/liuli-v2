import type { MarketTag } from "../../../types/api";
import { showTagError, TagOwners } from "../../../components/common/TagIdentities";
import { Button, Form, Input, Modal, Popconfirm, Select, Space, Table, message } from "antd";
import { useCallback, useState } from "react";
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

export function TagsSection() {
  const tags = useAsyncData(useCallback(listMarketTags, []), []);
  const [form] = Form.useForm<TagFormValues>();
  const [editing, setEditing] = useState<MarketTag | null>(null);
  const [typeFilter, setTypeFilter] = useState<MarketTag["types"][number]>();
  const filteredTags = typeFilter ? tags.data.filter((tag) => tag.types.includes(typeFilter)) : tags.data;

  function openEdit(record: MarketTag) {
    form.resetFields();
    form.setFieldsValue({ name: record.name });
    setEditing(record);
  }

  async function submit() {
    if (!editing) return;
    try {
      const values = await form.validateFields();
      await updateMarketTag(editing.id, { name: values.name });
      setEditing(null);
      await tags.refresh();
    } catch (error) {
      showTagError(error);
    }
  }

  async function toggle(record: MarketTag) {
    try {
      if (record.status === "active") await disableMarketTag(record.id);
      else await updateMarketTag(record.id, { status: "active" });
      message.success(record.status === "active" ? "标签已停用" : "标签已启用");
      await tags.refresh();
    } catch (error) {
      showTagError(error);
    }
  }

  return (
    <>
      <DataPanel
        toolbar={
          <>
            <Select
              allowClear
              size="small"
              placeholder="标签身份"
              value={typeFilter}
              style={{ width: 128 }}
              onChange={setTypeFilter}
              options={[
                { value: "stock", label: "标的" },
                { value: "track", label: "赛道" },
                { value: "hotword", label: "市场热词" }
              ]}
            />
            <div className="data-panel-toolbar-spacer" />
          </>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={tags.loading}
          dataSource={filteredTags}
          pagination={{ defaultPageSize: 10, showSizeChanger: true }}
          columns={[
            { title: "名称", dataIndex: "name" },
            { title: "归属对象", render: (_, record) => <TagOwners owners={record.owners} /> },
            { title: "来源", dataIndex: "source", render: (value) => value || "-" },
            { title: "全局状态", render: (_, record) => record.status === "active" ? "启用" : "停用" },
            {
              title: "操作",
              width: 170,
              render: (_, record) => (
                <Space>
                  <Button size="small" disabled={record.types.includes("stock")} onClick={() => openEdit(record)}>更名</Button>
                  <Popconfirm title={record.status === "active" ? "全局停用这个标签？" : "全局启用这个标签？"}
                    description={<TagOwners owners={record.owners} />} onConfirm={() => toggle(record)}>
                    <Button size="small" danger={record.status === "active"}
                      disabled={record.status === "active" && record.types.includes("stock")}>
                      {record.status === "active" ? "停用" : "启用"}
                    </Button>
                  </Popconfirm>
                </Space>
              )
            }
          ]}
        />
      </DataPanel>

      <Modal title="全局更名" open={Boolean(editing)} onCancel={() => setEditing(null)} onOk={submit} forceRender>
        <Form form={form} layout="vertical">
          <Form.Item label="影响范围"><TagOwners owners={editing?.owners} /></Form.Item>
          <Form.Item name="name" label="标签名称" rules={[{ required: true, whitespace: true, message: "请输入标签名称" }]}>
            <Input maxLength={128} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
