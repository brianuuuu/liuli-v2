import { tagLabels } from "../../../components/common/tagBindings";
import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { Button, Drawer, Input, Select, Space, Tag, Typography, message } from "antd";
import { UIEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listSourceItems } from "../../../api/marketRadar";
import { EmptyAction } from "../../../components/common/EmptyAction";
import type { MarketTag, SourceItem } from "../../../types/api";
import { FLASH_PAGE_SIZE, shouldLoadNextFlashPage } from "./flashPagination";
import { formatTime } from "./shared";

const FILTER_DEBOUNCE_MS = 300;

const sourceTypeOptions = [
  { value: "news", label: "新闻" },
  { value: "policy", label: "政策" },
  { value: "sentiment", label: "舆情" },
  { value: "announcement", label: "公告" },
  { value: "financial", label: "财报" }
];

const sourceFilterOptions = [
  { value: "东方财富", label: "东方财富" },
  { value: "富途牛牛", label: "富途牛牛" },
  { value: "cninfo", label: "巨潮" },
  { value: "雪球", label: "雪球" },
  { value: "微博", label: "微博" },
  { value: "知乎", label: "知乎" },
  { value: "股吧", label: "股吧" },
  { value: "X", label: "X" }
];

const sourceTypeNames: Record<string, string> = Object.fromEntries(sourceTypeOptions.map((option) => [option.value, option.label]));
const sourceFilterNames: Record<string, string> = Object.fromEntries(sourceFilterOptions.map((option) => [option.value, option.label]));

function sameText(a?: string | null, b?: string | null) {
  const normalize = (value?: string | null) => (value || "").replace(/\s+/g, "");
  return normalize(a) === normalize(b);
}

function isSentiment(item: SourceItem) {
  return item.source_type === "sentiment";
}

function flashDate(item: SourceItem) {
  return item.publish_time ? item.publish_time.slice(0, 10) : "未注明日期";
}

function formatClockTime(value?: string | null) {
  const full = formatTime(value);
  return full.length >= 19 ? full.slice(11, 19) : full;
}

const shanghaiDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

function formatDateHeading(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const now = new Date();
  const today = shanghaiDateFormatter.format(now);
  if (date === today) return `今天 · ${date}`;
  const yesterday = shanghaiDateFormatter.format(new Date(now.getTime() - 24 * 3600 * 1000));
  if (date === yesterday) return `昨天 · ${date}`;
  return date;
}

function extractItemTags(item: SourceItem, limit = 8): MarketTag[] {
  return (item.source_tags || [])
    .map((sourceTag) => sourceTag.tag)
    .filter((tag): tag is MarketTag => Boolean(tag))
    .slice(0, limit);
}

function dotClass(item: SourceItem) {
  if (item.is_important) return "flash-dot important";
  if (item.source_type === "announcement" || item.source_type === "financial") return "flash-dot filing";
  if (isSentiment(item)) return "flash-dot sentiment";
  return "flash-dot";
}

export function FlashSection() {
  const [sourceItems, setSourceItems] = useState<SourceItem[]>([]);
  const [loadingSources, setLoadingSources] = useState(true);
  const [loadingMoreSources, setLoadingMoreSources] = useState(false);
  const [hasMoreSources, setHasMoreSources] = useState(true);
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [sourceName, setSourceName] = useState<string | undefined>();
  const [sourceType, setSourceType] = useState<string | undefined>();
  const [authorInput, setAuthorInput] = useState("");
  const [author, setAuthor] = useState("");
  const [importantOnly, setImportantOnly] = useState(false);
  const [activeTag, setActiveTag] = useState<{ id: number; name: string } | null>(null);
  const [detail, setDetail] = useState<SourceItem | null>(null);
  const requestVersionRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const activeTagId = activeTag?.id ?? null;

  useEffect(() => {
    if (!keywordInput.trim()) {
      setKeyword("");
      return;
    }
    const timer = window.setTimeout(() => setKeyword(keywordInput), FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  useEffect(() => {
    if (!authorInput.trim()) {
      setAuthor("");
      return;
    }
    const timer = window.setTimeout(() => setAuthor(authorInput), FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [authorInput]);

  const loadSourcePage = useCallback(async (offset: number, replace: boolean) => {
    const version = replace ? ++requestVersionRef.current : requestVersionRef.current;
    if (replace) {
      setLoadingSources(true);
    } else {
      setLoadingMoreSources(true);
    }
    try {
      const page = await listSourceItems({
        limit: FLASH_PAGE_SIZE,
        offset,
        q: keyword.trim() || undefined,
        source_name: sourceName?.trim() || undefined,
        source_type: sourceType,
        important_only: importantOnly,
        tag_id: activeTagId ?? undefined,
        author: author.trim() || undefined
      });
      if (version !== requestVersionRef.current) return;
      const nextItems = page.items;
      setHasMoreSources(page.has_more);
      setSourceItems((currentItems) => {
        if (replace) return nextItems;
        const seenIds = new Set(currentItems.map((item) => item.id));
        return [...currentItems, ...nextItems.filter((item) => !seenIds.has(item.id))];
      });
      if (replace && scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
    } finally {
      if (version === requestVersionRef.current) {
        if (replace) {
          setLoadingSources(false);
        } else {
          setLoadingMoreSources(false);
        }
      }
    }
  }, [activeTagId, author, importantOnly, keyword, sourceName, sourceType]);

  const refreshFirstPage = useCallback(async () => {
    setHasMoreSources(true);
    await loadSourcePage(0, true);
  }, [loadSourcePage]);

  useEffect(() => {
    void refreshFirstPage();
  }, [refreshFirstPage]);

  const feedItems = useMemo(() => {
    const result: Array<{ type: "date"; date: string; key: string } | { type: "flash"; item: SourceItem; key: string }> = [];
    let lastDate = "";
    sourceItems.forEach((item) => {
      const currentDate = flashDate(item);
      if (currentDate !== lastDate) {
        result.push({ type: "date", date: currentDate, key: `date-${currentDate}` });
        lastDate = currentDate;
      }
      result.push({ type: "flash", item, key: `flash-${item.id}` });
    });
    return result;
  }, [sourceItems]);

  const activeFilterCount =
    Number(Boolean(keyword.trim())) +
    Number(Boolean(sourceName)) +
    Number(Boolean(sourceType)) +
    Number(Boolean(author.trim())) +
    Number(Boolean(activeTag)) +
    Number(importantOnly);

  function resetFilters() {
    setKeywordInput("");
    setKeyword("");
    setSourceName(undefined);
    setSourceType(undefined);
    setAuthorInput("");
    setAuthor("");
    setImportantOnly(false);
    setActiveTag(null);
  }

  function toggleTagFilter(tag: { id: number; name: string }) {
    setActiveTag((current) => (current?.id === tag.id ? null : { id: tag.id, name: tag.name }));
  }

  function handleFlashScroll(event: UIEvent<HTMLDivElement>) {
    if (loadingSources || loadingMoreSources || !hasMoreSources) return;
    const target = event.currentTarget;
    if (!shouldLoadNextFlashPage(target)) return;
    void loadSourcePage(sourceItems.length, false);
  }

  return (
    <>
      <div className="flash-layout">
        <div className="flash-content-column">
          <section className="flash-feed-panel">
            <div className="flash-command-bar">
              <div className="flash-command-primary">
                <div className="flash-toolbar-left" aria-label="快讯重要性筛选">
                  <button
                    type="button"
                    className={!importantOnly ? "flash-segment active" : "flash-segment"}
                    onClick={() => setImportantOnly(false)}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    className={importantOnly ? "flash-segment active important" : "flash-segment"}
                    onClick={() => setImportantOnly(true)}
                  >
                    重要
                  </button>
                </div>
                <div className="flash-command-summary">
                  {activeTag ? (
                    <Tag closable color="blue" onClose={() => setActiveTag(null)}>
                      标签：{activeTag.name}
                    </Tag>
                  ) : null}
                  {author.trim() ? (
                    <Tag
                      closable
                      onClose={() => {
                        setAuthorInput("");
                        setAuthor("");
                      }}
                    >
                      作者：{author.trim()}
                    </Tag>
                  ) : null}
                  {sourceName ? (
                    <Tag closable onClose={() => setSourceName(undefined)}>
                      来源：{sourceFilterNames[sourceName] || sourceName}
                    </Tag>
                  ) : null}
                  {sourceType ? (
                    <Tag closable onClose={() => setSourceType(undefined)}>
                      类型：{sourceTypeNames[sourceType] || sourceType}
                    </Tag>
                  ) : null}
                  {keyword.trim() ? (
                    <Tag
                      closable
                      onClose={() => {
                        setKeywordInput("");
                        setKeyword("");
                      }}
                    >
                      关键词：{keyword.trim()}
                    </Tag>
                  ) : null}
                </div>
              </div>
              <Space className="flash-command-actions" size={8}>
                <Button size="small" icon={<ReloadOutlined />} loading={loadingSources} onClick={refreshFirstPage}>
                  刷新
                </Button>
              </Space>
            </div>
            <div ref={scrollRef} className="flash-scroll" onScroll={handleFlashScroll}>
              <div className={loadingSources && sourceItems.length > 0 ? "flash-feed is-refreshing" : "flash-feed"}>
                {feedItems.map((entry) => {
                  if (entry.type === "date") {
                    return (
                      <div className="flash-date-row" key={entry.key}>
                        <div className="flash-date-label">{formatDateHeading(entry.date)}</div>
                      </div>
                    );
                  }
                  const item = entry.item;
                  const itemTags = extractItemTags(item);
                  const sentiment = isSentiment(item);
                  return (
                    <article className="flash-row" key={entry.key}>
                      <div className="flash-rail">
                        <span className="flash-rail-line" />
                        <span className={dotClass(item)} />
                      </div>
                      <button type="button" className="flash-line" onClick={() => setDetail(item)}>
                        <div className="flash-line-head">
                          <span className="flash-time" title={formatTime(item.publish_time)}>
                            {formatClockTime(item.publish_time)}
                          </span>
                          {sentiment && item.author ? (
                            <span
                              className="flash-author"
                              role="button"
                              tabIndex={0}
                              onClick={(event) => {
                                event.stopPropagation();
                                setAuthorInput(item.author || "");
                                setAuthor(item.author || "");
                              }}
                              onKeyDown={(event) => {
                                if (event.key !== "Enter" && event.key !== " ") return;
                                event.preventDefault();
                                event.stopPropagation();
                                setAuthorInput(item.author || "");
                                setAuthor(item.author || "");
                              }}
                            >
                              {item.author}
                            </span>
                          ) : null}
                          <span>{item.source_name}</span>
                          {sentiment ? (
                            <Tag color="purple">舆情</Tag>
                          ) : (
                            <span>{sourceTypeNames[item.source_type] || item.source_type}</span>
                          )}
                          {item.is_important ? <Tag color="orange">重要</Tag> : null}
                        </div>
                        {sentiment ? null : <div className="flash-title">{item.title}</div>}
                        {/* 快讯摘要常和标题一字不差，重复时只留标题 */}
                        {!sentiment && sameText(item.title, item.content) ? null : (
                          <div className={sentiment ? "flash-content sentiment" : "flash-content"}>{item.content}</div>
                        )}
                        {itemTags.length > 0 ? (
                          <div className="flash-tags">
                            {itemTags.map((tag) => (
                              <Tag
                                className={activeTagId === tag.id ? "flash-tag active" : "flash-tag"}
                                key={tag.id}
                                role="button"
                                tabIndex={0}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleTagFilter(tag);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key !== "Enter" && event.key !== " ") return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  toggleTagFilter(tag);
                                }}
                              >
                                {tag.name}{tag.types.length ? " · " + tag.types.map((kind) => tagLabels[kind]).join("/") : ""}
                              </Tag>
                            ))}
                          </div>
                        ) : null}
                      </button>
                    </article>
                  );
                })}
                {!loadingSources && feedItems.length === 0 ? <EmptyAction description="暂无快讯，可调整筛选条件或稍后刷新" /> : null}
                {loadingMoreSources ? <div className="flash-load-more">加载更多信息流...</div> : null}
                {!hasMoreSources && feedItems.length > 0 ? <div className="flash-load-more">已加载全部信息流</div> : null}
              </div>
            </div>
          </section>
        </div>

        <aside className="flash-filter-panel">
          <div className="flash-filter-head">
            <Typography.Title level={5}>筛选</Typography.Title>
            {activeFilterCount > 0 ? <span className="flash-filter-count">{activeFilterCount} 项生效</span> : null}
          </div>
          <Space orientation="vertical" size={12} style={{ width: "100%" }}>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索标题或正文"
              value={keywordInput}
              onChange={(event) => setKeywordInput(event.target.value)}
              onPressEnter={() => setKeyword(keywordInput)}
            />
            <Select
              allowClear
              showSearch
              placeholder="来源"
              value={sourceName}
              options={sourceFilterOptions}
              optionFilterProp="label"
              onChange={setSourceName}
            />
            <Select allowClear placeholder="类型" value={sourceType} options={sourceTypeOptions} onChange={setSourceType} />
            <Input
              allowClear
              placeholder="舆情作者"
              value={authorInput}
              onChange={(event) => setAuthorInput(event.target.value)}
              onPressEnter={() => setAuthor(authorInput)}
            />
            <Button block disabled={activeFilterCount === 0} onClick={resetFilters}>
              重置筛选
            </Button>
          </Space>
        </aside>
      </div>

      <Drawer
        title="快讯详情"
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        width={580}
      >
        {detail ? (() => {
          const content = detail.content || "";
          const match = content.match(/^【(.*?)】(.*)$/s);
          const lead = match ? match[1] : null;
          const body = match ? match[2].trim() : content;
          const sentiment = isSentiment(detail);
          const detailTags = extractItemTags(detail, 12);

          return (
            <div className="flash-detail-container">
              {sentiment ? null : <h2 className="flash-detail-title">{detail.title}</h2>}

              <div className="flash-detail-meta">
                {sentiment && detail.author ? (
                  <>
                    <span className="flash-detail-meta-item" style={{ fontWeight: 600 }}>{detail.author}</span>
                    <span className="flash-detail-meta-divider">|</span>
                  </>
                ) : null}
                <span className="flash-detail-meta-item" style={{ fontWeight: 600, color: "var(--ll-accent)" }}>
                  {detail.source_name}
                </span>
                <span className="flash-detail-meta-divider">|</span>
                <span className="flash-detail-meta-item">
                  <Tag style={{ margin: 0, fontSize: "11px", height: "18px", lineHeight: "16px" }}>
                    {sourceTypeNames[detail.source_type] || detail.source_type}
                  </Tag>
                </span>
                <span className="flash-detail-meta-divider">|</span>
                <span className="flash-detail-meta-item">
                  {formatTime(detail.publish_time)}
                </span>
              </div>

              {detailTags.length > 0 ? (
                <div className="flash-tags flash-detail-tags">
                  {detailTags.map((tag) => (
                    <Tag
                      key={tag.id}
                      className={activeTagId === tag.id ? "flash-tag active" : "flash-tag"}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        toggleTagFilter(tag);
                        setDetail(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        toggleTagFilter(tag);
                        setDetail(null);
                      }}
                    >
                      {tag.name}{tag.types.length ? " · " + tag.types.map((kind) => tagLabels[kind]).join("/") : ""}
                    </Tag>
                  ))}
                </div>
              ) : null}

              {lead ? (
                <div className="flash-detail-lead">
                  {lead}
                </div>
              ) : null}

              <div className="flash-detail-body">
                {body}
              </div>

              <div className="flash-detail-actions">
                <Button
                  size="small"
                  onClick={() => {
                    navigator.clipboard.writeText(content);
                    message.success("已复制正文");
                  }}
                >
                  复制原文
                </Button>
                {detail.source_url ? (
                  <Button
                    size="small"
                    type="primary"
                    href={detail.source_url}
                    target="_blank"
                  >
                    查看外部链接
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })() : null}
      </Drawer>
    </>
  );
}
