import { showTagError } from "../../../components/common/TagIdentities";
import { apiErrorDetail } from "../../../api/client";
import { EllipsisOutlined, SearchOutlined } from "@ant-design/icons";
import { Button, Dropdown, Form, Input, Modal, Select, Space, Switch, Table, Tooltip, message } from "antd";
import type { MenuProps } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { changeTrackStatus, createTrack, deleteTrack, listTracks, updateTrack } from "../../../api/trackDiscovery";
import { CountLabel } from "../../../components/common/CountLabel";
import { EmptyAction } from "../../../components/common/EmptyAction";
import { DataPanel } from "../../../components/common/DataPanel";
import { useAsyncData } from "../../../hooks/useAsyncData";
import type { Track } from "../../../types/api";
import {
  ARCHIVED_STATUS,
  confidenceLabel,
  industryPhaseLabel,
  marketPhaseLabel,
  nullableTierSorter,
  StatusTag,
  thesisStatusOptions,
  TrackScoreCell,
  TrackTierCell
} from "./shared";
import { CycleJudgmentCell, ScoreSource, VerificationDate } from "../TrackResearchCells";
import { TRACK_CYCLES } from "../trackTrendPresentation";

type TrackFormValues = {
  name: string;
  description?: string;
  status: string;
};

function nullableScoreSorter(a: Track, b: Track, order?: "ascend" | "descend" | null) {
  const left = a.overall_score;
  const right = b.overall_score;
  if (left == null && right == null) return 0;
  if (left == null) return order === "ascend" ? 1 : -1;
  if (right == null) return order === "ascend" ? -1 : 1;
  return Number(left) - Number(right);
}

export function TracksSection() {
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [keyword, setKeyword] = useState("");
  const [showMore, setShowMore] = useState(false);
  // 归档等同软删除：后端默认不返回，只有切到"归档"这个回收站视图才单独去取。
  const archivedView = statusFilter === ARCHIVED_STATUS;
  const tracks = useAsyncData(
    useCallback(() => (archivedView ? listTracks({ status: ARCHIVED_STATUS }) : listTracks()), [archivedView]),
    []
  );
  const [editing, setEditing] = useState<Track | null>(null);
  const [open, setOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState<Track | null>(null);
  const [form] = Form.useForm<TrackFormValues>();
  const [statusForm] = Form.useForm<{ new_status: string; reason?: string }>();

  const statusButtons = useMemo(() => {
    const counts = archivedView
      ? ({ [ARCHIVED_STATUS]: tracks.loading ? undefined : tracks.data.length } as Record<string, number | undefined>)
      : tracks.data.reduce((acc, item) => {
          acc[item.status] = (acc[item.status] || 0) + 1;
          return acc;
        }, {} as Record<string, number | undefined>);
    return [
      { value: undefined as string | undefined, label: "全部", count: archivedView ? null : tracks.data.length },
      ...thesisStatusOptions.map((opt) => ({
        value: opt.value,
        label: opt.label,
        count: counts[opt.value] ?? null
      }))
    ];
  }, [archivedView, tracks.data, tracks.loading]);

  const rows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return tracks.data.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!q) return true;
      return item.name.toLowerCase().includes(q) || (item.current_view || "").toLowerCase().includes(q);
    });
  }, [tracks.data, statusFilter, keyword]);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (editing) {
      form.setFieldsValue({
        name: editing.name,
        description: editing.description || undefined,
        status: editing.status
      });
    } else {
      form.setFieldsValue({ status: "candidate" });
    }
  }, [editing, form, open]);

  function openCreate() {
    setEditing(null);
    setOpen(true);
  }

  function openEdit(record: Track) {
    setEditing(record);
    setOpen(true);
  }

  async function submit() {
    const values = await form.validateFields();
    const payload = {
      name: values.name,
      description: values.description || null,
      status: values.status
    };
    try {
      if (editing) {
        await updateTrack(editing.id, payload);
        message.success("赛道已更新");
      } else {
        const saved = await createTrack(payload);
        if (saved.reused) {
          openEdit(saved);
          message.info("同名赛道已存在，已打开编辑");
          return;
        }
        message.success("赛道已保存");
      }
    } catch (error) {
      showTagError(error);
      return;
    }
    setOpen(false);
    await tracks.refresh();
  }

  function openStatus(record: Track) {
    setStatusOpen(record);
    statusForm.setFieldsValue({ new_status: record.status });
  }

  async function submitStatus() {
    if (!statusOpen) return;
    const values = await statusForm.validateFields();
    await changeTrackStatus(statusOpen.id, values.new_status, values.reason || null);
    message.success("状态已变更");
    setStatusOpen(null);
    await tracks.refresh();
  }

  const refreshTracks = tracks.refresh;

  const archive = useCallback(async (record: Track) => {
    await changeTrackStatus(record.id, ARCHIVED_STATUS, "archive from web");
    message.success("赛道已归档");
    await refreshTracks();
  }, [refreshTracks]);

  const remove = useCallback(async (record: Track) => {
    try {
      await deleteTrack(record.id);
      message.success("候选赛道已删除");
      await refreshTracks();
    } catch (error) {
      message.error(apiErrorDetail(error, "候选赛道删除失败"));
    }
  }, [refreshTracks]);

  const confirmArchive = useCallback((record: Track) => {
    Modal.confirm({
      title: `归档赛道「${record.name}」？`,
      okText: "归档",
      okType: "danger",
      cancelText: "取消",
      onOk: () => archive(record)
    });
  }, [archive]);

  const confirmRemove = useCallback((record: Track) => {
    Modal.confirm({
      title: `物理删除候选赛道「${record.name}」？`,
      okText: "删除",
      okType: "danger",
      cancelText: "取消",
      onOk: () => remove(record)
    });
  }, [remove]);

  const columns = useMemo<ColumnsType<Track>>(() => {
    const base: ColumnsType<Track> = [
      {
        title: "赛道",
        dataIndex: "name",
        width: 126,
        fixed: "left",
        ellipsis: true,
        render: (value: string, record) => (
          <Link className="track-name-link" to={`/track-discovery/tracks/${record.id}`}>
            {value}
          </Link>
        )
      },
      {
        title: "状态",
        dataIndex: "status",
        width: 72,
        render: (value) => <StatusTag status={value} compact />
      },
      ...TRACK_CYCLES.map(({ cycle, label, window }) => ({
        title: <Tooltip title={window}>{label}</Tooltip>,
        key: cycle,
        width: 64,
        align: "center" as const,
        render: (_: unknown, record: Track) => (
          <CycleJudgmentCell
            view={record.cycle_views?.[cycle]}
            latestSnapshotId={record.latest_snapshot_id}
            latestResearchDate={record.research_date}
            compact
          />
        )
      })),
      {
        title: "六维",
        key: "score",
        width: 88,
        align: "right",
        sorter: nullableScoreSorter,
        render: (_, record) => (
          <span className="track-score-inline">
            <TrackScoreCell score={record.overall_score} grade={record.track_grade} />
            <ScoreSource
              source={record.score_source}
              latestSnapshotId={record.latest_snapshot_id}
              latestResearchDate={record.research_date}
              compact
            />
          </span>
        )
      },
      {
        title: "关注",
        dataIndex: "heat_tier",
        width: 64,
        align: "center",
        sorter: (a, b, order) => nullableTierSorter(a.heat_tier, b.heat_tier, order),
        render: (value?: string | null) => <TrackTierCell tier={value} />
      },
      {
        title: "产业 / 市场",
        key: "phase",
        width: 112,
        render: (_, record) => {
          const ind = industryPhaseLabel(record.industry_phase);
          const mkt = marketPhaseLabel(record.market_phase);
          if (ind === "-" && mkt === "-") return <span className="track-cell-empty">—</span>;
          return <span className="track-phase-pair">{ind} / {mkt}</span>;
        }
      },
      {
        title: "当前判断",
        dataIndex: "current_view",
        ellipsis: { showTitle: false },
        render: (value?: string | null) =>
          value ? (
            <Tooltip title={value} placement="topLeft">
              <span className="track-view-ellipsis">{value}</span>
            </Tooltip>
          ) : (
            <span className="track-cell-empty">—</span>
          )
      }
    ];

    const extraCols: ColumnsType<Track> = showMore
      ? [
          {
            title: "置信",
            dataIndex: "confidence_level",
            width: 58,
            align: "center",
            render: (value) => {
              const text = confidenceLabel(value);
              return text === "-" ? <span className="track-cell-empty">—</span> : text;
            }
          },
          {
            title: "最新研究",
            dataIndex: "research_date",
            width: 98,
            align: "right",
            sorter: (a, b) => String(a.research_date || "").localeCompare(String(b.research_date || "")),
            render: (value) => <span className="track-date-cell">{value || "—"}</span>
          },
          {
            title: "验证日期",
            key: "verification",
            width: 90,
            align: "right",
            sorter: (a, b) =>
              String(a.next_verification_date || "9999").localeCompare(String(b.next_verification_date || "9999")),
            render: (_, record) => (
              <VerificationDate date={record.next_verification_date} note={record.next_verification} compact />
            )
          }
        ]
      : [];

    const actionCol: ColumnsType<Track>[number] = {
      title: "操作",
      key: "actions",
      width: 92,
      align: "right",
      fixed: "right",
      render: (_, record) => {
        const menuItems: MenuProps["items"] = [
          { key: "status", label: "变更状态" },
          record.status === "candidate"
            ? { key: "delete", label: "删除赛道", danger: true }
            : { key: "archive", label: "归档赛道", danger: true, disabled: record.status === ARCHIVED_STATUS }
        ];
        return (
          <Space size={2}>
            <Button size="small" type="link" onClick={() => openEdit(record)}>编辑</Button>
            <Dropdown
              trigger={["click"]}
              placement="bottomRight"
              menu={{
                items: menuItems,
                onClick: ({ key }) => {
                  if (key === "status") openStatus(record);
                  if (key === "delete") confirmRemove(record);
                  if (key === "archive") confirmArchive(record);
                }
              }}
            >
              <Button size="small" type="text" aria-label="更多操作" icon={<EllipsisOutlined />} />
            </Dropdown>
          </Space>
        );
      }
    };

    return [...base, ...extraCols, actionCol];
  }, [showMore, confirmArchive, confirmRemove]);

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
                  <CountLabel label={item.label} count={item.count} />
                </Button>
              ))}
            </Space>
            <div className="data-panel-toolbar-spacer" />
            <Input
              allowClear
              size="small"
              prefix={<SearchOutlined />}
              placeholder="搜索赛道"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              style={{ width: 156 }}
            />
            <Tooltip title="展开置信度、最新研究日期与验证日期">
              <span className="report-note-toggle">
                显示更多
                <Switch size="small" checked={showMore} onChange={setShowMore} />
              </span>
            </Tooltip>
            <Button size="small" type="primary" onClick={openCreate}>新增赛道</Button>
          </>
        }
      >
        <Table
          rowKey="id"
          size="small"
          className="track-compact-table"
          loading={tracks.loading}
          dataSource={rows}
          columns={columns}
          scroll={{ x: showMore ? 1260 : 980 }}
          pagination={{ defaultPageSize: 20, showSizeChanger: true, hideOnSinglePage: true }}
          locale={{ emptyText: <EmptyAction description={keyword.trim() ? "未找到匹配赛道" : "暂无已跟踪赛道"} /> }}
        />
      </DataPanel>

      <Modal title={editing ? "编辑赛道" : "新增赛道"} open={open} onCancel={() => { setOpen(false); setEditing(null); }} onOk={submit} destroyOnHidden forceRender width={480}>
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="name" label="赛道名称" rules={[{ required: true, message: "请输入赛道名称" }]}>
            <Input />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item name="status" label="状态" rules={[{ required: true, message: "请选择状态" }]}>
            <Select options={thesisStatusOptions} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title="变更状态" open={Boolean(statusOpen)} onCancel={() => setStatusOpen(null)} onOk={submitStatus} destroyOnHidden>
        <Form form={statusForm} layout="vertical" preserve={false}>
          <Form.Item name="new_status" label="新状态" rules={[{ required: true, message: "请选择状态" }]}>
            <Select options={thesisStatusOptions} />
          </Form.Item>
          <Form.Item name="reason" label="原因">
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
