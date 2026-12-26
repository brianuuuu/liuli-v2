import { Col, Form, Input, Modal, Row, Select, Tabs, message } from "antd";
import { useEffect, useState } from "react";
import { apiErrorDetail } from "../../api/client";
import {
  createKnowledgeResearcher,
  updateKnowledgeResearcher,
  type KnowledgeResearcher,
  type KnowledgeResearcherPayload
} from "../../api/knowledge";

const researcherDefaults: KnowledgeResearcherPayload = {
  researcher_code: "",
  display_name: "",
  status: "active",
  intro: "",
  soul: "",
  method: ""
};

type Props = {
  open: boolean;
  researcher: KnowledgeResearcher | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
};

export function ResearcherEditModal({ open, researcher, onClose, onSaved }: Props) {
  const [form] = Form.useForm<KnowledgeResearcherPayload>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue(
      researcher
        ? {
            researcher_code: researcher.researcher_code,
            display_name: researcher.display_name,
            status: researcher.status,
            intro: researcher.intro || "",
            soul: researcher.soul || "",
            method: researcher.method || ""
          }
        : researcherDefaults
    );
  }, [open, researcher, form]);

  async function handleOk() {
    let values: KnowledgeResearcherPayload;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    try {
      if (researcher) {
        await updateKnowledgeResearcher(researcher.id, values);
        message.success("研究员已更新");
      } else {
        await createKnowledgeResearcher(values);
        message.success("研究员已新增");
      }
      onClose();
      await onSaved();
    } catch (error) {
      message.error(apiErrorDetail(error, researcher ? "研究员更新失败" : "研究员新增失败"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title={researcher ? `编辑研究员 · ${researcher.display_name}` : "新增研究员"}
      width={860}
      style={{ top: 36 }}
      open={open}
      confirmLoading={submitting}
      onCancel={onClose}
      onOk={() => void handleOk()}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item name="researcher_code" label="编号" rules={[{ required: true, message: "请输入编号" }]}>
              <Input disabled={!!researcher} placeholder="analyst_001" />
            </Form.Item>
          </Col>
          <Col span={10}>
            <Form.Item name="display_name" label="展示名称" rules={[{ required: true, message: "请输入展示名称" }]}>
              <Input placeholder="A股标的研究员" />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item name="status" label="状态" rules={[{ required: true, message: "请选择状态" }]}>
              <Select options={[{ value: "active", label: "启用" }, { value: "archived", label: "归档" }]} />
            </Form.Item>
          </Col>
        </Row>
        <Tabs
          items={[
            {
              key: "intro",
              label: "简介",
              forceRender: true,
              children: (
                <Form.Item name="intro" label="简介">
                  <Input.TextArea rows={12} placeholder="研究员定位、适用边界和使用说明" />
                </Form.Item>
              )
            },
            {
              key: "soul",
              label: "价值观",
              forceRender: true,
              children: (
                <Form.Item name="soul" label="价值观">
                  <Input.TextArea rows={12} placeholder="世界观、长期偏好、禁区和研究人格" />
                </Form.Item>
              )
            },
            {
              key: "method",
              label: "方法论",
              forceRender: true,
              children: (
                <Form.Item name="method" label="方法论">
                  <Input.TextArea rows={12} placeholder="分析框架、评分习惯、估值习惯和输出要求" />
                </Form.Item>
              )
            }
          ]}
        />
      </Form>
    </Modal>
  );
}
