import {
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FolderOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SearchOutlined,
  TagOutlined,
  UnorderedListOutlined
} from "@ant-design/icons";
import { AutoComplete, Button, Drawer, Form, Input, Modal, Popconfirm, Row, Col, Segmented, Select, Space, Table, Tabs, Tag, Tooltip, Tree, Typography, message, notification } from "antd";
import type { ColumnsType } from "antd/es/table";
import { UIEvent, useCallback, useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import { createPortal } from "react-dom";
import { moduleTabs } from "../../app/navigation";
import { apiErrorDetail } from "../../api/client";
import { noteToPayload } from "./notePayload";
import { formatFeedbackImportSummary, hasImportFailure } from "./researchFeedbackImport";
import {
  archiveKnowledgeNote,
  archiveKnowledgeNoteGroup,
  createKnowledgeNote,
  createKnowledgeNoteGroup,
  createKnowledgePrompt,
  createKnowledgeResearcher,
  deleteKnowledgeNote,
  deleteKnowledgePrompt,
  deleteKnowledgeResearcher,
  deleteKnowledgeResearchFeedback,
  downloadKnowledgeExternalSkillArchive,
  listKnowledgeExternalSkillFiles,
  listKnowledgeExternalSkills,
  listKnowledgeNoteGroups,
  listKnowledgeNotes,
  listKnowledgePrompts,
  listKnowledgeResearchers,
  listKnowledgeResearchFeedback,
  importKnowledgeResearchFeedback,
  readKnowledgeExternalSkillFile,
  restoreKnowledgeNote,
  updateKnowledgeNote,
  updateKnowledgeNoteGroup,
  updateKnowledgePrompt,
  updateKnowledgeResearcher
} from "../../api/knowledge";
import type {
  KnowledgeExternalSkill,
  KnowledgeExternalSkillFileContent,
  KnowledgeExternalSkillFileNode,
  KnowledgeNote,
  KnowledgeNoteGroup,
  KnowledgeNotePayload,
  KnowledgePrompt,
  KnowledgePromptPayload,
  KnowledgeResearchFeedback,
  KnowledgeResearcher,
  KnowledgeResearcherPayload
} from "../../api/knowledge";
import { listMarketTags } from "../../api/marketRadar";
import { DataPanel } from "../../components/common/DataPanel";
import { EmptyAction } from "../../components/common/EmptyAction";
import { MarkdownViewer } from "../../components/common/MarkdownViewer";
import { PageHeader } from "../../components/common/PageHeader";
import { ModuleTabs } from "../../components/layout/ModuleTabs";
import { useAsyncData } from "../../hooks/useAsyncData";
import type { MarketTag } from "../../types/api";
import {
  KNOWLEDGE_NOTES_PAGE_SIZE,
  groupKnowledgeNotesByDate,
  mergeKnowledgeNotePage,
  refreshKnowledgeNoteQuery,
  shouldLoadNextKnowledgeNotePage
} from "./knowledgeNotesTimeline";
import { getReportContent } from "../../api/reports";

const noteTypeOptions = [
  { value: "review", label: "复盘" },
  { value: "principle", label: "投资原则" },
  { value: "mistake", label: "错误案例" },
  { value: "track", label: "赛道观察" },
  { value: "stock", label: "标的研究" },
  { value: "market", label: "市场观察" }
];


const promptDefaults: KnowledgePromptPayload = {
  prompt_key: "market_radar.extract_daily_hotwords_deepseek",
  title: "",
  target_task: "market_radar.extract_daily_hotwords_deepseek",
  provider: "deepseek",
  model: "deepseek-v4-flash",
  system_prompt: "",
  user_prompt: "",
  response_format: "json_object",
  status: "active"
};

const noteDefaults: KnowledgeNotePayload = {
  title: "",
  content: "",
  note_type: "",
  group_id: null,
  related_module: null,
  related_id: null,
  tags: null,
  tag_ids: [],
  status: "active"
};

const researcherDefaults: KnowledgeResearcherPayload = {
  researcher_code: "",
  display_name: "",
  status: "active",
  intro: "",
  soul: "",
  method: ""
};

const compactPromptFormStyle = { marginBottom: 10 };

function formatDateTime(value?: string | null) {
  if (!value) return "-";
  return value.replace("T", " ").slice(0, 16);
}

function noteTypeLabel(value: string) {
  return noteTypeOptions.find((item) => item.value === value)?.label || value;
}

function deriveQuickNoteTitle(content: string) {
  const firstLine = content.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "未命名笔记";
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}...` : firstLine;
}

function noteSaveErrorMessage(error: unknown) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "msg" in item) return String((item as { msg: unknown }).msg);
        return "";
      })
      .filter(Boolean)
      .join("；") || "请稍后重试";
  }
  return "请稍后重试";
}

function isLongNote(content: string) {
  return content.length > 260 || content.split(/\r?\n/).length > 5;
}

function noteCardDateTime(note: KnowledgeNote) {
  return formatDateTime(note.updated_at || note.created_at);
}

function NotesSection() {
  const groups = useAsyncData(useCallback(() => listKnowledgeNoteGroups("active"), []), [] as KnowledgeNoteGroup[]);
  const tagData = useAsyncData(useCallback(() => listMarketTags(), []), [] as MarketTag[]);
  const [notes, setNotes] = useState<KnowledgeNote[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [scopeKey, setScopeKey] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<number | undefined>();
  const [tagSearchText, setTagSearchText] = useState("");
  const [keyword, setKeyword] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [editingNote, setEditingNote] = useState<KnowledgeNote | null>(null);
  const [noteDrawerOpen, setNoteDrawerOpen] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<KnowledgeNoteGroup | null>(null);
  const [quickForm] = Form.useForm<KnowledgeNotePayload>();
  const [editForm] = Form.useForm<KnowledgeNotePayload>();
  const [groupForm] = Form.useForm<{ name: string; sort_order: number }>();
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [savingQuick, setSavingQuick] = useState(false);
  const [isEditingGroups, setIsEditingGroups] = useState(false);
  const [confirmingNoteId, setConfirmingNoteId] = useState<number | null>(null);
  const [expandedNoteIds, setExpandedNoteIds] = useState<Set<number>>(() => new Set());
  const quickContentValue = Form.useWatch("content", quickForm);

  const statusFilter: "active" | "archived" = scopeKey === "archived" ? "archived" : "active";
  const ungroupedFilter = scopeKey === "ungrouped";
  const groupFilter = scopeKey.startsWith("group:") ? Number(scopeKey.slice("group:".length)) : undefined;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedKeyword(keyword.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const activeTags = useMemo(() => tagData.data.filter((tag) => tag.status === "active"), [tagData.data]);
  const tagOptions = useMemo(() => activeTags.map((tag) => ({ value: tag.id, label: `#${tag.name}` })), [activeTags]);
  const groupOptions = useMemo(() => groups.data.map((group) => ({ value: group.id, label: group.name })), [groups.data]);
  const orderedNotes = useMemo(
    () => groupKnowledgeNotesByDate(notes).flatMap((group) => group.items),
    [notes]
  );

  const currentScopeTitle = useMemo(() => {
    if (scopeKey === "archived") return "已归档";
    if (scopeKey === "ungrouped") return "未分组";
    if (groupFilter != null) return groups.data.find((group) => group.id === groupFilter)?.name || "分组笔记";
    return "全部笔记";
  }, [groupFilter, groups.data, scopeKey]);

  // 标签联想候选：按输入关键字实时匹配，最多展示 30 条保持轻量
  const tagAutoCompleteOptions = useMemo(() => {
    const q = tagSearchText.trim().replace(/^#/, "").toLowerCase();
    const matched = q
      ? activeTags.filter((tag) => tag.name.toLowerCase().includes(q))
      : activeTags;
    return matched.slice(0, 30).map((tag) => ({
      value: `#${tag.name}`,
      label: `#${tag.name}`,
      tagId: tag.id
    }));
  }, [activeTags, tagSearchText]);

  const hasActiveFilters = Boolean(debouncedKeyword || tagFilter != null || scopeKey !== "all");

  const loadNotes = useCallback(async (offset: number, replace: boolean) => {
    if (replace) {
      setLoading(true);
    } else {
      setLoadingMore(true);
    }
    try {
      const query = refreshKnowledgeNoteQuery({
        status: statusFilter,
        group_id: statusFilter === "active" && !ungroupedFilter ? groupFilter : undefined,
        ungrouped: statusFilter === "active" && ungroupedFilter ? true : undefined,
        tag_id: tagFilter,
        q: debouncedKeyword || undefined,
        limit: KNOWLEDGE_NOTES_PAGE_SIZE,
        offset
      });
      query.offset = offset;
      const page = await listKnowledgeNotes(query);
      setTotal(page.total);
      setHasMore(page.has_more);
      setNotes((current) => replace ? page.items : mergeKnowledgeNotePage(current, page.items));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [debouncedKeyword, groupFilter, statusFilter, tagFilter, ungroupedFilter]);

  useEffect(() => {
    void loadNotes(0, true);
  }, [loadNotes]);

  useEffect(() => {
    quickForm.setFieldsValue(noteDefaults);
  }, [quickForm]);

  useEffect(() => {
    quickForm.setFieldValue("group_id", groupFilter ?? null);
  }, [groupFilter, quickForm]);

  useEffect(() => {
    if (!noteDrawerOpen) return;
    editForm.setFieldsValue(editingNote ? noteToPayload(editingNote) : noteDefaults);
  }, [editForm, editingNote, noteDrawerOpen]);

  useEffect(() => {
    if (!groupModalOpen) return;
    groupForm.setFieldsValue({
      name: editingGroup?.name || "",
      sort_order: editingGroup?.sort_order ?? groups.data.length + 1
    });
  }, [editingGroup, groupForm, groupModalOpen, groups.data.length]);

  async function refreshFirstPage() {
    await loadNotes(0, true);
  }

  function selectGroup(groupId: number) {
    setScopeKey(`group:${groupId}`);
  }

  function selectTag(tag: { id: number; name: string }) {
    setTagFilter(tag.id);
    setTagSearchText(`#${tag.name}`);
  }

  function resetAllFilters() {
    setScopeKey("all");
    setTagFilter(undefined);
    setTagSearchText("");
    setKeyword("");
    setDebouncedKeyword("");
  }

  function toggleNoteExpanded(noteId: number) {
    setExpandedNoteIds((current) => {
      const next = new Set(current);
      if (next.has(noteId)) {
        next.delete(noteId);
      } else {
        next.add(noteId);
      }
      return next;
    });
  }

  async function submitQuickNote() {
    if (savingQuick) return;
    const values = await quickForm.validateFields();
    const content = String(values.content || "").trim();
    if (!content) {
      message.warning("请输入笔记内容");
      return;
    }
    setSavingQuick(true);
    try {
      await createKnowledgeNote({ ...noteDefaults, ...values, content, title: deriveQuickNoteTitle(content), status: "active" });
      quickForm.resetFields();
      quickForm.setFieldsValue({ ...noteDefaults, group_id: groupFilter ?? null });
      setComposerExpanded(false);
      message.success("笔记已保存");
      await refreshFirstPage();
    } catch (error) {
      message.error(`笔记保存失败：${noteSaveErrorMessage(error)}`);
    } finally {
      setSavingQuick(false);
    }
  }

  async function submitEditNote() {
    if (!editingNote) return;
    const values = await editForm.validateFields();
    try {
      await updateKnowledgeNote(editingNote.id, { ...noteToPayload(editingNote), ...values });
      setNoteDrawerOpen(false);
      setEditingNote(null);
      message.success("笔记已更新");
      await refreshFirstPage();
    } catch (error) {
      message.error(`笔记更新失败：${noteSaveErrorMessage(error)}`);
    }
  }

  async function archiveNote(note: KnowledgeNote) {
    await archiveKnowledgeNote(note.id);
    message.success("笔记已归档");
    await refreshFirstPage();
  }

  async function removeNote(note: KnowledgeNote) {
    await deleteKnowledgeNote(note.id);
    message.success("笔记已删除");
    await refreshFirstPage();
  }

  async function restoreNote(note: KnowledgeNote) {
    await restoreKnowledgeNote(note.id);
    message.success("笔记已恢复");
    await refreshFirstPage();
  }

  async function submitGroup() {
    const values = await groupForm.validateFields();
    if (editingGroup) {
      await updateKnowledgeNoteGroup(editingGroup.id, { ...editingGroup, ...values, sort_order: Number(values.sort_order || 0) });
      message.success("分组已更新");
    } else {
      await createKnowledgeNoteGroup({ name: values.name, sort_order: Number(values.sort_order || 0), status: "active" });
      message.success("分组已新增");
    }
    setGroupModalOpen(false);
    setEditingGroup(null);
    await groups.refresh();
  }

  async function softDeleteGroup(group: KnowledgeNoteGroup) {
    await archiveKnowledgeNoteGroup(group.id);
    if (groupFilter === group.id) setScopeKey("all");
    message.success("分组已删除，笔记已移至未分组");
    await groups.refresh();
    await refreshFirstPage();
  }

  function handleScroll(event: UIEvent<HTMLDivElement>) {
    if (!shouldLoadNextKnowledgeNotePage(event.currentTarget, hasMore, loading || loadingMore)) return;
    void loadNotes(notes.length, false);
  }

  function openGroupModal(group: KnowledgeNoteGroup | null) {
    setEditingGroup(group);
    setGroupModalOpen(true);
  }

  const hasQuickDraft = Boolean(String(quickContentValue || "").trim());

  useEffect(() => {
    if (!composerExpanded || hasQuickDraft) return;
    const handleClickOutside = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      const composer = document.querySelector(".knowledge-flomo-composer");
      if (composer && composer.contains(target)) return;
      if (target instanceof Element && target.closest?.(".ant-select-dropdown")) return;
      setComposerExpanded(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [composerExpanded, hasQuickDraft]);

  useEffect(() => {
    if (!isEditingGroups) return;
    const handleClickOutside = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      const sidebar = document.querySelector(".knowledge-notes-sidebar");
      if (sidebar && sidebar.contains(target)) return;
      if (target instanceof Element && target.closest?.(".ant-popover, .ant-modal-root, .ant-select-dropdown, .ant-message")) return;
      setIsEditingGroups(false);
    };
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [isEditingGroups]);

  return (
    <>
      <div className="knowledge-notes-layout">
        <aside className="knowledge-notes-sidebar">
          <div className="knowledge-sidebar-scroll">
            <div className="knowledge-sidebar-section">
              <button
                type="button"
                className={scopeKey === "all" ? "knowledge-group-row active" : "knowledge-group-row"}
                onClick={() => setScopeKey("all")}
              >
                <UnorderedListOutlined className="knowledge-nav-icon" />
                <span className="group-name-text">全部笔记</span>
              </button>
            </div>

            <div className="knowledge-sidebar-section">
              <div className="knowledge-sidebar-section-head">
                <span>分组</span>
                <button
                  type="button"
                  className={isEditingGroups ? "knowledge-sidebar-action active" : "knowledge-sidebar-action"}
                  onClick={() => setIsEditingGroups((value) => !value)}
                  title={isEditingGroups ? "完成编辑" : "管理分组"}
                >
                  {isEditingGroups ? "完成" : <EditOutlined />}
                </button>
              </div>
              {groups.data.map((group) => (
                <div
                  className={scopeKey === `group:${group.id}` ? "knowledge-group-row active" : "knowledge-group-row"}
                  key={group.id}
                  onClick={() => selectGroup(group.id)}
                >
                  <span className="group-name-text">{group.name}</span>
                  {isEditingGroups ? (
                    <Space size={2} onClick={(e) => e.stopPropagation()}>
                      <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openGroupModal(group)} />
                      <Popconfirm
                        title="删除这个分组？"
                        description="这是软删除，分组内笔记会移动到未分组。"
                        okText="删除"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => softDeleteGroup(group)}
                      >
                        <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </Space>
                  ) : null}
                </div>
              ))}
              {isEditingGroups ? (
                <Button
                  type="dashed"
                  block
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => openGroupModal(null)}
                  style={{ marginTop: 6 }}
                >
                  新增分组
                </Button>
              ) : null}
            </div>

            <div className="knowledge-sidebar-section">
              <button
                type="button"
                className={scopeKey === "ungrouped" ? "knowledge-group-row active" : "knowledge-group-row"}
                onClick={() => setScopeKey("ungrouped")}
              >
                <InboxOutlined className="knowledge-nav-icon" />
                <span className="group-name-text">未分组</span>
              </button>
              <button
                type="button"
                className={scopeKey === "archived" ? "knowledge-group-row active" : "knowledge-group-row"}
                onClick={() => setScopeKey("archived")}
              >
                <FolderOutlined className="knowledge-nav-icon" />
                <span className="group-name-text">已归档</span>
              </button>
            </div>
          </div>
        </aside>

        <main className="knowledge-notes-main">
          <div className="knowledge-notes-toolbar">
            <div className="knowledge-notes-toolbar-left">
              <span className="knowledge-scope-title">{currentScopeTitle}</span>
              <span className="knowledge-scope-count">{total}</span>
            </div>
            <div className="knowledge-notes-toolbar-right">
              <AutoComplete
                value={tagSearchText}
                options={tagAutoCompleteOptions}
                onChange={(value) => {
                  setTagSearchText(value);
                  if (!value.trim()) {
                    setTagFilter(undefined);
                  } else {
                    const normalized = value.trim().replace(/^#/, "").toLowerCase();
                    const exact = activeTags.find((tag) => tag.name.toLowerCase() === normalized);
                    if (!exact && tagFilter != null) setTagFilter(undefined);
                  }
                }}
                onSelect={(_value, option) => {
                  const tagId = (option as { tagId?: number }).tagId;
                  if (tagId != null) setTagFilter(tagId);
                }}
                notFoundContent={tagSearchText.trim() ? "无匹配标签" : null}
                className="knowledge-toolbar-tag-search"
              >
                <Input
                  size="small"
                  allowClear
                  prefix={<TagOutlined />}
                  placeholder="按标签筛选"
                />
              </AutoComplete>
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索笔记"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                className="knowledge-toolbar-search"
              />
              {hasActiveFilters ? (
                <Button size="small" type="text" onClick={resetAllFilters}>
                  重置
                </Button>
              ) : null}
              <Button
                size="small"
                type="text"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={refreshFirstPage}
                title="刷新"
              />
            </div>
          </div>

          {statusFilter === "active" ? (
            <Form
              form={quickForm}
              layout="vertical"
              className={composerExpanded || hasQuickDraft ? "knowledge-flomo-composer expanded" : "knowledge-flomo-composer"}
            >
              <Form.Item name="content" className="knowledge-quick-content">
                <Input.TextArea
                  autoSize={composerExpanded || hasQuickDraft ? { minRows: 3, maxRows: 7 } : { minRows: 1, maxRows: 3 }}
                  placeholder="记录判断、复盘或想法...（Ctrl+Enter 快速保存）"
                  onFocus={() => setComposerExpanded(true)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                      event.preventDefault();
                      void submitQuickNote();
                    }
                  }}
                />
              </Form.Item>
              {composerExpanded || hasQuickDraft ? (
                <div className="knowledge-flomo-footer">
                  <div className="knowledge-flomo-controls">
                    <Form.Item name="group_id">
                      <Select size="small" allowClear placeholder="分组" options={groupOptions} style={{ width: 132 }} />
                    </Form.Item>
                    <Form.Item name="tag_ids" className="knowledge-flomo-tags-item">
                      <Select
                        size="small"
                        mode="multiple"
                        allowClear
                        showSearch
                        maxTagCount="responsive"
                        placeholder="#添加标签"
                        options={tagOptions}
                        optionFilterProp="label"
                      />
                    </Form.Item>
                  </div>
                  <div className="knowledge-flomo-actions">
                    {!hasQuickDraft ? (
                      <Button size="small" type="text" onClick={() => setComposerExpanded(false)}>
                        收起
                      </Button>
                    ) : null}
                    <Button size="small" type="primary" loading={savingQuick} disabled={!hasQuickDraft} onClick={submitQuickNote}>
                      保存
                    </Button>
                  </div>
                </div>
              ) : null}
            </Form>
          ) : null}

          <div className="knowledge-notes-scroll" onScroll={handleScroll}>
            <div className="knowledge-notes-list">
              {orderedNotes.map((note) => {
                const long = isLongNote(note.content);
                const expanded = expandedNoteIds.has(note.id);
                return (
                  <article className="knowledge-note-row" key={note.id}>
                    <div className={confirmingNoteId === note.id ? "knowledge-note-card actions-pinned" : "knowledge-note-card"}>
                      <div className="knowledge-note-header">
                        <div className="knowledge-note-meta">
                          <span className="meta-time">{noteCardDateTime(note)}</span>
                          <span className="meta-sep" aria-hidden="true">·</span>
                          {note.group ? (
                            <button
                              type="button"
                              className="meta-group-link"
                              onClick={() => selectGroup(note.group!.id)}
                            >
                              {note.group.name}
                            </button>
                          ) : (
                            <span className="meta-group-tag">未分组</span>
                          )}
                          {note.note_type ? (
                            <span className="meta-type-tag">{noteTypeLabel(note.note_type)}</span>
                          ) : null}
                          {note.tags.map((tag) => (
                            <button
                              type="button"
                              key={tag.id}
                              className="meta-tag-link"
                              onClick={() => selectTag(tag)}
                            >
                              #{tag.name}
                            </button>
                          ))}
                        </div>
                        <div className="knowledge-note-actions">
                          <Space size={4}>
                            <Button
                              type="text"
                              size="small"
                              icon={<EditOutlined />}
                              onClick={() => { setEditingNote(note); setNoteDrawerOpen(true); }}
                              className="knowledge-note-action-btn"
                            >
                              编辑
                            </Button>
                            {note.status === "active" ? (
                              <Button
                                type="text"
                                size="small"
                                icon={<FolderOutlined />}
                                onClick={() => archiveNote(note)}
                                className="knowledge-note-action-btn"
                              >
                                归档
                              </Button>
                            ) : (
                              <Button
                                type="text"
                                size="small"
                                icon={<RollbackOutlined />}
                                onClick={() => restoreNote(note)}
                                className="knowledge-note-action-btn"
                              >
                                恢复
                              </Button>
                            )}
                            <Popconfirm
                              title="删除这条笔记？"
                              description="删除后进入已删除，可恢复。"
                              okText="删除"
                              cancelText="取消"
                              onOpenChange={(open) => setConfirmingNoteId(open ? note.id : null)}
                              onConfirm={() => removeNote(note)}
                            >
                              <Button type="text" size="small" danger icon={<DeleteOutlined />} className="knowledge-note-action-btn danger">
                                删除
                              </Button>
                            </Popconfirm>
                          </Space>
                        </div>
                      </div>
                      <p className={long && !expanded ? "knowledge-note-content clamped" : "knowledge-note-content"}>
                        {note.content}
                      </p>
                      {long ? (
                        <button
                          type="button"
                          className="knowledge-note-expand"
                          onClick={() => toggleNoteExpanded(note.id)}
                        >
                          {expanded ? "收起" : "展开全文"}
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
            {!loading && notes.length === 0 ? (
              <EmptyAction description={statusFilter === "archived" ? "暂无已归档笔记" : "暂无匹配笔记，可直接在上方记录"} />
            ) : null}
            {loadingMore ? <div className="knowledge-load-more">加载更多笔记...</div> : null}
            {!hasMore && notes.length > 0 ? <div className="knowledge-load-more">已加载全部笔记</div> : null}
          </div>
        </main>
      </div>

      <Drawer
        title={
          <Space>
            <EditOutlined style={{ color: "var(--ll-accent)" }} />
            <span>编辑知识笔记</span>
          </Space>
        }
        width={620}
        open={noteDrawerOpen}
        onClose={() => setNoteDrawerOpen(false)}
        destroyOnClose
        closeIcon={false}
        extra={
          <Space size={8}>
            <Button onClick={() => setNoteDrawerOpen(false)}>取消</Button>
            <Button type="primary" onClick={submitEditNote}>保存</Button>
          </Space>
        }
      >
        <Form form={editForm} layout="vertical" className="knowledge-drawer-form">
          <Row gutter={10}>
            <Col span={18}>
              <Form.Item name="title" label="标题" rules={[{ required: true, message: "请输入标题" }]}>
                <Input placeholder="输入知识笔记的标题..." showCount maxLength={100} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="group_id" label="分组">
                <Select allowClear placeholder="未分组" options={groupOptions} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="content" label="正文" rules={[{ required: true, message: "请输入正文" }]}>
            <Input.TextArea rows={8} placeholder="在这里写下你的研究结论、逻辑、证据或投资原则..." showCount maxLength={5000} />
          </Form.Item>
          <Form.Item name="tag_ids" label="关联标签">
            <Select mode="multiple" allowClear showSearch options={tagOptions} optionFilterProp="label" placeholder="选择或搜索关联标签词（可多选）" />
          </Form.Item>
          <div className="knowledge-drawer-hint">
            <InfoCircleOutlined style={{ color: "var(--ll-accent)", marginRight: 6 }} />
            <span>修改笔记将同步到该笔记在各赛道或标的回溯视图中的展示内容。</span>
          </div>
        </Form>
      </Drawer>

      <Modal title={editingGroup ? "编辑分组" : "新增分组"} open={groupModalOpen} onCancel={() => setGroupModalOpen(false)} onOk={submitGroup} destroyOnHidden>
        <Form form={groupForm} layout="vertical">
          <Form.Item name="name" label="分组名称" rules={[{ required: true, message: "请输入分组名称" }]}>
            <Input />
          </Form.Item>
          <Form.Item name="sort_order" label="排序">
            <Input type="number" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

function PromptSection() {
  const prompts = useAsyncData(useCallback(listKnowledgePrompts, []), []);
  const [editing, setEditing] = useState<KnowledgePrompt | null>(null);
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<KnowledgePromptPayload>();

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue(editing ? { ...editing } : promptDefaults);
  }, [editing, form, open]);

  async function submit() {
    const values = await form.validateFields();
    if (editing) {
      await updateKnowledgePrompt(editing.id, values);
      message.success("Prompt 已更新");
    } else {
      await createKnowledgePrompt(values);
      message.success("Prompt 已新增");
    }
    setOpen(false);
    await prompts.refresh();
  }

  async function remove(record: KnowledgePrompt) {
    await deleteKnowledgePrompt(record.id);
    message.success("Prompt 已删除");
    await prompts.refresh();
  }

  const promptColumns: ColumnsType<KnowledgePrompt> = [
    { title: "名称", dataIndex: "title" },
    { title: "Key", dataIndex: "prompt_key", ellipsis: true },
    { title: "适用任务", dataIndex: "target_task", ellipsis: true },
    { title: "模型", dataIndex: "model", width: 160 },
    { title: "状态", dataIndex: "status", width: 90, render: (value) => <Tag color={value === "active" ? "green" : "default"}>{String(value)}</Tag> },
    {
      title: "操作",
      width: 130,
      render: (_, record) => (
        <Space size={6}>
          <Button size="small" onClick={() => { setEditing(record); setOpen(true); }}>编辑</Button>
          <Popconfirm title="删除这个 Prompt？" description={record.title} okText="删除" cancelText="取消" onConfirm={() => remove(record)}>
            <Button size="small" danger>删除</Button>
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
            <div className="data-panel-toolbar-spacer" />
            <Button size="small" type="primary" onClick={() => { setEditing(null); setOpen(true); }}>新增 Prompt</Button>
          </>
        }
      >
        <Table rowKey="id" size="small" loading={prompts.loading} dataSource={prompts.data} columns={promptColumns} pagination={{ defaultPageSize: 10, showSizeChanger: true }} />
      </DataPanel>
      <Modal title={editing ? "编辑 Prompt" : "新增 Prompt"} width={980} style={{ top: 24 }} open={open} onCancel={() => setOpen(false)} onOk={submit} destroyOnHidden>
        <Form form={form} layout="vertical">
          <Row gutter={12}>
            <Col span={16}>
              <Form.Item name="title" label="名称" style={compactPromptFormStyle} rules={[{ required: true, message: "请输入名称" }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="status" label="状态" style={compactPromptFormStyle} rules={[{ required: true }]}>
                <Select options={[{ value: "active", label: "启用" }, { value: "disabled", label: "停用" }]} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="prompt_key" label="Key" style={compactPromptFormStyle} rules={[{ required: true, message: "请输入 Key" }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="target_task" label="适用任务" style={compactPromptFormStyle} rules={[{ required: true, message: "请输入适用任务" }]}>
                <Input />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="provider" label="服务商" style={compactPromptFormStyle} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="model" label="模型" style={compactPromptFormStyle} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="response_format" label="输出格式" style={compactPromptFormStyle} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="system_prompt" label="System Prompt" style={compactPromptFormStyle} rules={[{ required: true, message: "请输入 System Prompt" }]}>
            <Input.TextArea rows={6} />
          </Form.Item>
          <Form.Item name="user_prompt" label="User Prompt" rules={[{ required: true, message: "请输入 User Prompt" }]}>
            <Input.TextArea rows={12} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

function stripMarkdownFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, "");
}

function resolveSkillClient(item: KnowledgeExternalSkill): string | null {
  if (item.client) return item.client;
  if (!item.slug.includes("/")) return null;
  return item.slug.split("/")[0] || null;
}

function ExternalSkillsSection() {
  const skills = useAsyncData(useCallback(listKnowledgeExternalSkills, []), [] as KnowledgeExternalSkill[]);
  const [clientFilter, setClientFilter] = useState<string>("all");
  const [keyword, setKeyword] = useState("");
  const [expandedSkillSlug, setExpandedSkillSlug] = useState<string | null>(null);
  const [fileTreeBySlug, setFileTreeBySlug] = useState<Record<string, KnowledgeExternalSkillFileNode>>({});
  const [loadingSkillSlug, setLoadingSkillSlug] = useState<string | null>(null);
  const [downloadingSlug, setDownloadingSlug] = useState<string | null>(null);
  const [previewingSkillFile, setPreviewingSkillFile] = useState<KnowledgeExternalSkillFileContent | null>(null);
  const [previewMode, setPreviewMode] = useState<"rendered" | "source">("rendered");
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);

  useEffect(() => {
    if (!previewFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPreviewFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewFullscreen]);

  const clientOptions = useMemo(() => {
    const clients = Array.from(new Set(skills.data.map(resolveSkillClient).filter((value): value is string => !!value))).sort();
    if (!clients.length) return [];
    return [{ label: "全部", value: "all" }, ...clients.map((item) => ({ label: item, value: item }))];
  }, [skills.data]);

  const activeClientFilter = clientOptions.some((option) => option.value === clientFilter) ? clientFilter : "all";

  const filteredSkills = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return skills.data.filter((item) => {
      const client = resolveSkillClient(item);
      if (activeClientFilter !== "all" && client !== activeClientFilter) return false;
      if (!query) return true;
      return [item.display_name, item.name, item.slug, client, item.description]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(query));
    });
  }, [skills.data, activeClientFilter, keyword]);

  async function loadSkillTree(slug: string) {
    if (fileTreeBySlug[slug]) return;
    setLoadingSkillSlug(slug);
    try {
      const nextTree = await listKnowledgeExternalSkillFiles(slug);
      setFileTreeBySlug((current) => ({ ...current, [slug]: nextTree }));
    } catch (error) {
      message.error(`目录树加载失败：${apiErrorDetail(error)}`);
    } finally {
      setLoadingSkillSlug(null);
    }
  }

  async function toggleSkillDirectory(record: KnowledgeExternalSkill, event: MouseEvent<HTMLElement>) {
    event.stopPropagation();
    const nextSlug = expandedSkillSlug === record.slug ? null : record.slug;
    setExpandedSkillSlug(nextSlug);
    if (nextSlug) await loadSkillTree(nextSlug);
  }

  async function openFile(path: string) {
    setFileLoading(true);
    setPreviewMode(path.toLowerCase().endsWith(".md") ? "rendered" : "source");
    try {
      setPreviewingSkillFile(await readKnowledgeExternalSkillFile(path));
    } catch (error) {
      message.error(`只读文件加载失败：${apiErrorDetail(error)}`);
    } finally {
      setFileLoading(false);
    }
  }

  async function downloadSkillArchive(record: KnowledgeExternalSkill) {
    setDownloadingSlug(record.slug);
    try {
      const { blob, filename } = await downloadKnowledgeExternalSkillArchive(record.slug);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      message.error(`ZIP 打包下载失败：${apiErrorDetail(error)}`);
    } finally {
      setDownloadingSlug(null);
    }
  }

  async function copyPreviewContent() {
    if (!previewingSkillFile?.content) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(previewingSkillFile.content);
      } else {
        const area = document.createElement("textarea");
        area.value = previewingSkillFile.content;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      message.success("已复制文件内容");
    } catch {
      message.error("复制失败");
    }
  }

  function toTreeData(node: KnowledgeExternalSkillFileNode): any {
    return {
      title: node.name,
      key: node.path,
      isLeaf: node.type === "file",
      nodeType: node.type,
      children: node.children.map(toTreeData)
    };
  }

  function renderSkillDirectory(record: KnowledgeExternalSkill) {
    const tree = fileTreeBySlug[record.slug];
    if (!tree || loadingSkillSlug === record.slug) {
      return <Typography.Text type="secondary">目录树加载中</Typography.Text>;
    }
    return (
      <div className="knowledge-skill-expanded-tree">
        <Tree
          blockNode
          showLine
          treeData={[toTreeData(tree)]}
          defaultExpandAll
          onSelect={(_, info) => {
            const node = info.node as any;
            if (node.nodeType === "file") void openFile(String(node.key));
          }}
        />
      </div>
    );
  }

  function closePreview() {
    setPreviewingSkillFile(null);
    setPreviewFullscreen(false);
  }

  async function refreshSkills() {
    setExpandedSkillSlug(null);
    setFileTreeBySlug({});
    closePreview();
    await skills.refresh();
  }

  const isMarkdownPreview = !!previewingSkillFile?.path.toLowerCase().endsWith(".md");

  const skillColumns: ColumnsType<KnowledgeExternalSkill> = [
    {
      title: "Skill",
      dataIndex: "display_name",
      width: 260,
      render: (_, record) => {
        const expanded = expandedSkillSlug === record.slug;
        const shortSlug = record.slug.includes("/") ? record.slug.split("/").slice(1).join("/") : record.slug;
        const title = record.display_name || record.name;
        return (
          <div className="knowledge-skill-cell">
            <Button
              size="small"
              type="text"
              className="knowledge-skill-expand-btn"
              aria-label={expanded ? "收起目录树" : "展开目录树"}
              onClick={(event) => void toggleSkillDirectory(record, event)}
            >
              {expanded ? "-" : "+"}
            </Button>
            <div className="knowledge-skill-identity">
              <div className="knowledge-skill-title-row">
                <button
                  type="button"
                  className="knowledge-skill-title-btn"
                  title={title}
                  onClick={() => void openFile(record.skill_path)}
                >
                  {title}
                </button>
                {record.version ? <Tag className="knowledge-skill-meta-tag">v{record.version}</Tag> : null}
                {record.status && record.status !== "active" ? (
                  <Tag className="knowledge-skill-meta-tag">{record.status}</Tag>
                ) : null}
              </div>
              {title !== shortSlug ? (
                <span className="knowledge-skill-slug" title={record.slug}>{shortSlug}</span>
              ) : null}
            </div>
          </div>
        );
      }
    },
    {
      title: "客户端",
      dataIndex: "client",
      width: 92,
      render: (_: string | null | undefined, record: KnowledgeExternalSkill) => (
        <span className="knowledge-skill-client-badge">{resolveSkillClient(record) || "通用"}</span>
      )
    },
    {
      title: "描述",
      dataIndex: "description",
      render: (value: string) =>
        value ? (
          <Tooltip title={value} placement="topLeft" styles={{ root: { maxWidth: 480 } }}>
            <div className="knowledge-skill-desc">{value}</div>
          </Tooltip>
        ) : (
          "-"
        )
    },
    { title: "更新时间", dataIndex: "updated_at", width: 150, render: formatDateTime },
    {
      title: "操作",
      key: "actions",
      width: 140,
      render: (_, record) => (
        <Space size={6}>
          <Button size="small" onClick={() => void openFile(record.skill_path)}>查看</Button>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            loading={downloadingSlug === record.slug}
            onClick={() => void downloadSkillArchive(record)}
          >
            ZIP
          </Button>
        </Space>
      )
    }
  ];

  return (
    <DataPanel
      toolbar={
        <>
          {clientOptions.length > 0 ? (
            <Segmented size="small" value={activeClientFilter} options={clientOptions} onChange={(value) => setClientFilter(String(value))} />
          ) : null}
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined />}
            placeholder="搜索 Skill"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            style={{ width: 200 }}
          />
          <div className="data-panel-toolbar-spacer" />
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void refreshSkills()}>刷新文件状态</Button>
        </>
      }
    >
      <Table
        rowKey="slug"
        size="small"
        loading={skills.loading}
        dataSource={filteredSkills}
        columns={skillColumns}
        pagination={{ defaultPageSize: 10, showSizeChanger: true }}
        expandable={{
          expandedRowKeys: expandedSkillSlug ? [expandedSkillSlug] : [],
          expandedRowRender: renderSkillDirectory,
          expandIcon: () => null,
          showExpandColumn: false
        }}
      />
      <Modal
        title={previewingSkillFile?.path || "只读文件预览"}
        width={previewFullscreen ? "100vw" : 920}
        style={previewFullscreen ? { top: 0, maxWidth: "100vw", margin: 0, paddingBottom: 0 } : { top: 32 }}
        className={previewFullscreen ? "knowledge-skill-preview-modal-fullscreen" : undefined}
        styles={
          previewFullscreen
            ? {
                wrapper: { overflow: "hidden" },
                container: {
                  height: "100vh",
                  borderRadius: 0,
                  display: "flex",
                  flexDirection: "column"
                },
                body: {
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden"
                }
              }
            : undefined
        }
        keyboard={!previewFullscreen}
        open={!!previewingSkillFile || fileLoading}
        onCancel={closePreview}
        footer={null}
        destroyOnHidden
      >
        {fileLoading ? (
          <Typography.Text type="secondary">文件加载中...</Typography.Text>
        ) : previewingSkillFile ? (
          <>
            <div className="knowledge-skill-preview-header">
              {isMarkdownPreview ? (
                <Segmented
                  size="small"
                  value={previewMode}
                  options={[
                    { label: "渲染", value: "rendered" },
                    { label: "源码", value: "source" }
                  ]}
                  onChange={(value) => setPreviewMode(value as "rendered" | "source")}
                />
              ) : (
                <Typography.Text type="secondary">{previewingSkillFile.name}</Typography.Text>
              )}
              <Space size={6}>
                <Button
                  size="small"
                  icon={previewFullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
                  onClick={() => setPreviewFullscreen((current) => !current)}
                >
                  {previewFullscreen ? "退出全屏" : "全屏"}
                </Button>
                <Button size="small" icon={<CopyOutlined />} onClick={() => void copyPreviewContent()}>
                  复制
                </Button>
              </Space>
            </div>
            {isMarkdownPreview && previewMode === "rendered" ? (
              <div className="knowledge-skill-preview-body">
                <MarkdownViewer content={stripMarkdownFrontmatter(previewingSkillFile.content)} />
              </div>
            ) : (
              <pre className="knowledge-skill-code-view">{previewingSkillFile.content}</pre>
            )}
          </>
        ) : null}
      </Modal>
    </DataPanel>
  );
}

function ResearcherSection() {
  const researchers = useAsyncData(useCallback(listKnowledgeResearchers, []), [] as KnowledgeResearcher[]);
  const [editingResearcher, setEditingResearcher] = useState<KnowledgeResearcher | null>(null);
  const [viewingResearcher, setViewingResearcher] = useState<KnowledgeResearcher | null>(null);
  const [researcherOpen, setResearcherOpen] = useState(false);
  const [researcherForm] = Form.useForm<KnowledgeResearcherPayload>();

  useEffect(() => {
    if (!researcherOpen) return;
    researcherForm.setFieldsValue(
      editingResearcher
        ? {
            researcher_code: editingResearcher.researcher_code,
            display_name: editingResearcher.display_name,
            status: editingResearcher.status,
            intro: editingResearcher.intro || "",
            soul: editingResearcher.soul || "",
            method: editingResearcher.method || ""
          }
        : researcherDefaults
    );
  }, [editingResearcher, researcherForm, researcherOpen]);

  async function submitResearcher() {
    const values = await researcherForm.validateFields();
    if (editingResearcher) {
      await updateKnowledgeResearcher(editingResearcher.id, values);
      message.success("研究员已更新");
    } else {
      await createKnowledgeResearcher(values);
      message.success("研究员已新增");
    }
    setResearcherOpen(false);
    await researchers.refresh();
  }

  async function removeResearcher(record: KnowledgeResearcher) {
    try {
      await deleteKnowledgeResearcher(record.id);
      message.success("研究员已删除");
      await researchers.refresh();
    } catch (error) {
      message.error(apiErrorDetail(error, "研究员删除失败"));
    }
  }

  const researcherColumns: ColumnsType<KnowledgeResearcher> = [
    { title: "编号", dataIndex: "researcher_code", width: 130 },
    { title: "展示名称", dataIndex: "display_name", width: 180 },
    { title: "简介", dataIndex: "intro", width: 260, ellipsis: true, render: (value) => value || "-" },
    { title: "Profile 文件", dataIndex: "profile_path", ellipsis: true },
    { title: "状态", dataIndex: "status", width: 90, render: (value) => <Tag color={value === "active" ? "green" : "default"}>{String(value)}</Tag> },
    { title: "最后更新时间", dataIndex: "updated_at", width: 160, render: formatDateTime },
    {
      title: "操作",
      width: 180,
      render: (_, record) => (
        <Space size={6}>
          <Button size="small" onClick={() => setViewingResearcher(record)}>查看</Button>
          <Button size="small" onClick={() => { setEditingResearcher(record); setResearcherOpen(true); }}>编辑</Button>
          <Popconfirm title="删除这个研究员？" description={record.display_name} okText="删除" cancelText="取消" onConfirm={() => removeResearcher(record)}>
            <Button size="small" danger>删除</Button>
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
            <div className="data-panel-toolbar-spacer" />
            <Button size="small" icon={<ReloadOutlined />} onClick={() => researchers.refresh()}>刷新</Button>
            <Button size="small" type="primary" onClick={() => { setEditingResearcher(null); setResearcherOpen(true); }}>新增研究员</Button>
          </>
        }
      >
        <Table rowKey="id" size="small" loading={researchers.loading} dataSource={researchers.data} columns={researcherColumns} pagination={{ defaultPageSize: 8 }} scroll={{ x: 1130 }} />
      </DataPanel>
      {viewingResearcher && createPortal(
        <div className="full-screen-reader-overlay">
          <div className="full-screen-reader-close" onClick={() => setViewingResearcher(null)}>
            <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </div>
          <div className="full-screen-reader-content">
            {viewingResearcher.profile_content ? (
              <MarkdownViewer content={viewingResearcher.profile_content} />
            ) : (
              <Typography.Text type="secondary">暂无内容</Typography.Text>
            )}
          </div>
        </div>,
        document.body
      )}
      <Modal title={editingResearcher ? "编辑研究员" : "新增研究员"} width={860} style={{ top: 36 }} open={researcherOpen} onCancel={() => setResearcherOpen(false)} onOk={submitResearcher} destroyOnHidden>
        <Form form={researcherForm} layout="vertical">
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="researcher_code" label="编号" rules={[{ required: true, message: "请输入编号" }]}>
                <Input disabled={!!editingResearcher} placeholder="analyst_001" />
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
    </>
  );
}

function isMarkdownReportPath(path?: string | null): boolean {
  if (!path) return true;
  return path.trim().toLowerCase().endsWith(".md");
}

function ResearchFeedbackSection() {
  const feedback = useAsyncData(useCallback(listKnowledgeResearchFeedback, []), [] as KnowledgeResearchFeedback[]);
  const [viewing, setViewing] = useState<KnowledgeResearchFeedback | null>(null);
  const [reportContent, setReportContent] = useState("");
  const [reportLoading, setReportLoading] = useState(false);
  const [importingId, setImportingId] = useState<number | null>(null);
  const [bulkImporting, setBulkImporting] = useState(false);

  async function viewFeedback(record: KnowledgeResearchFeedback) {
    setViewing(record);
    setReportContent("");
    if (!record.report_id) {
      setReportContent("暂无可读报告。");
      return;
    }
    setReportLoading(true);
    try {
      setReportContent(await getReportContent(record.report_id));
    } catch {
      setReportContent("报告文件不存在或无法读取。");
    } finally {
      setReportLoading(false);
    }
  }

  async function importFeedback(record: KnowledgeResearchFeedback) {
    setImportingId(record.id);
    try {
      const result = await importKnowledgeResearchFeedback(record.id);
      if (hasImportFailure(result)) {
        message.warning(formatFeedbackImportSummary(result));
      } else {
        message.success(formatFeedbackImportSummary(result));
      }
      await feedback.refresh();
    } catch (error) {
      const showImportError = Modal.error;
      showImportError({
        title: "导入失败",
        content: apiErrorDetail(error) || "未识别可导入的报告类型"
      });
    } finally {
      setImportingId(null);
    }
  }

  async function importAllPendingFeedback() {
    setBulkImporting(true);
    try {
      // 与安卓待办同一份后端判定：可导入类型、尚未导入、正文末尾带可解析的 JSON
      const pendingFeedback = await listKnowledgeResearchFeedback(true);
      if (!pendingFeedback.length) {
        message.success("没有待导入的报告");
        return;
      }
      const failures = (
        await Promise.all(
          pendingFeedback.map(async (record) => {
            try {
              await importKnowledgeResearchFeedback(record.id);
              return null;
            } catch (error) {
              return { title: record.title, reason: apiErrorDetail(error) || "未知错误" };
            }
          })
        )
      ).filter((item): item is { title: string; reason: string } => item !== null);
      const successCount = pendingFeedback.length - failures.length;
      const summary = `一键导入完成：成功 ${successCount} 个，失败 ${failures.length} 个`;
      if (failures.length) {
        // 逐条列出失败原因，否则只看到失败个数，还得一份份点开重试才知道哪里错了；用不阻塞的通知
        notification.warning({
          message: summary,
          duration: 0,
          description: (
            <ul style={{ paddingLeft: 18, marginBottom: 0 }}>
              {failures.map((item) => (
                <li key={item.title}>
                  {item.title}：{item.reason}
                </li>
              ))}
            </ul>
          )
        });
      } else {
        message.success(summary);
      }
      await feedback.refresh();
    } finally {
      setBulkImporting(false);
    }
  }

  async function removeFeedback(record: KnowledgeResearchFeedback) {
    try {
      await deleteKnowledgeResearchFeedback(record.id);
      message.success("研究回流已删除");
      await feedback.refresh();
    } catch (error) {
      message.error(apiErrorDetail(error, "研究回流删除失败"));
    }
  }

  const feedbackColumns: ColumnsType<KnowledgeResearchFeedback> = [
    { title: "标题", dataIndex: "title", width: 320, ellipsis: true },
    { title: "研究员编号", dataIndex: "researcher_code", width: 130, render: (value) => value || "-" },
    { title: "Skill 名称", dataIndex: "skill_name", width: 150, render: (value) => value || "-" },
    { title: "业务模块", dataIndex: "business_module", width: 120, render: (value) => value || "-" },
    { title: "来源", dataIndex: "source", width: 130, ellipsis: true, render: (value) => <span style={{ whiteSpace: "nowrap" }}>{value || "-"}</span> },
    { title: "状态", dataIndex: "status", width: 100, render: (value) => value || "-" },
    { title: "回流时间", dataIndex: "returned_at", width: 150, render: formatDateTime },
    { title: "更新时间", dataIndex: "updated_at", width: 150, render: formatDateTime },
    {
      title: "操作",
      width: 190,
      render: (_, record) => (
        <Space size={6}>
          <Button size="small" onClick={() => void viewFeedback(record)}>查看</Button>
          <Button className="import-feedback" size="small" loading={importingId === record.id} onClick={() => void importFeedback(record)}>导入</Button>
          <Popconfirm
            title="删除这条研究回流？"
            description="仅删除回流记录，报告仍保留在报告库。"
            okText="删除"
            cancelText="取消"
            onConfirm={() => removeFeedback(record)}
          >
            <Button size="small" danger>删除</Button>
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
            <div className="data-panel-toolbar-spacer" />
            <Button size="small" icon={<ReloadOutlined />} onClick={() => feedback.refresh()}>刷新</Button>
            <Button size="small" className="import-feedback" loading={bulkImporting} onClick={() => void importAllPendingFeedback()}>一键导入</Button>
          </>
        }
      >
        <Table rowKey="id" size="small" loading={feedback.loading} dataSource={feedback.data} columns={feedbackColumns} pagination={{ defaultPageSize: 10, showSizeChanger: true }} />
      </DataPanel>
      {viewing && createPortal(
        <div className="full-screen-reader-overlay">
          <div className="full-screen-reader-close" onClick={() => setViewing(null)}>
            <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </div>
          <div className="full-screen-reader-content">
            {reportLoading ? (
              <Typography.Text type="secondary">读取中...</Typography.Text>
            ) : isMarkdownReportPath(viewing.report_path) && reportContent ? (
              <MarkdownViewer content={reportContent} />
            ) : (
              <Typography.Paragraph copyable={Boolean(reportContent)} style={{ whiteSpace: "pre-wrap" }}>
                {reportContent || "暂无报告内容"}
              </Typography.Paragraph>
            )}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export function KnowledgePage() {
  const [activeTab, setActiveTab] = useState("notes");

  function content() {
    if (activeTab === "prompts") return <PromptSection />;
    if (activeTab === "external-skills") return <ExternalSkillsSection />;
    if (activeTab === "researchers") return <ResearcherSection />;
    if (activeTab === "research-feedback") return <ResearchFeedbackSection />;
    return <NotesSection />;
  }

  return (
    <>
      <PageHeader title="知识库" description="笔记 · Prompt · Skills · 回流" />
      <ModuleTabs activeKey={activeTab} items={moduleTabs.knowledge} onChange={setActiveTab} />
      {content()}
    </>
  );
}
