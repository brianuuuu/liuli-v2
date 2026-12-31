# 琉璃对外 MCP 工具接口清单

> 代码位置：`invest_assistant/modules/basic/mcp/`——`server.py` 注册工具、`registry.py` 权限元数据、`service.py` 统一执行与返回信封、`projection.py` 返回投影、`auth.py` 客户端鉴权、`tools/*.py` 各业务包装。
> 本文按当前代码整理，接口以代码为准；设计背景见 `docs/liuli_mcp_design.md`。

## 1 接入方式

| 项 | 值 |
|---|---|
| 协议 | MCP Streamable HTTP（FastMCP） |
| 挂载路径 | 后端 `/mcp`（`bootstrap/app.py` 中 `app.mount("/mcp", mcp_asgi_app)`） |
| 服务名 | `liuli` |
| 传输参数 | `streamable_http_path="/"`、`json_response=True`、`stateless_http=False` |
| 鉴权 | 请求头 `Authorization: Bearer <token>`，required scope `mcp` |
| 对外地址 | 配置项 `mcp_public_base_url`，默认 `http://127.0.0.1:8000`；issuer、resource server URL 和允许的 host/origin 都由它推导 |

客户端配置存在 `system_config` 的 `mcp.clients`（该配置项必须 enabled），值是 JSON 对象，键为客户端名：

```json
{
  "codex": {
    "enabled": true,
    "token": "……",
    "allowed_tools": [
      "market_radar.search_source_items",
      "portfolio.get_overview"
    ],
    "max_result_limit": 50,
    "local_only": true
  }
}
```

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | bool | `true` | 关掉后该客户端所有调用都鉴权失败 |
| `token` | string | 必填 | Bearer token，缺失或非字符串的客户端条目会被直接忽略 |
| `allowed_tools` | string[] | `[]` | 工具白名单，**不在名单里的工具一律拒绝**，注册表里存在也不行 |
| `max_result_limit` | int | `50` | 该客户端单次返回条数上限，归一化到 1..100 |
| `local_only` | bool | `true` | 仅解析存储，代码里当前没有据此做来源校验，内网限制靠部署侧 |

鉴权链路：Bearer token → 常量时间比对匹配客户端 → `AccessToken.client_id` 记为客户端名 → 每次工具调用再按客户端名取配置 → 校验工具在 `allowed_tools` 内 → 执行。

## 2 通用约定

### 2.1 limit 生效规则

只读工具统一走 `execute_read_tool`：

- 上限取客户端 `max_result_limit`（1..100）；若工具在 `registry` 里声明了自己的 `max_result_limit`，取两者较大值——工具级配置只用于**放宽**，不会把客户端上限调低；
- 实际 limit = `min(请求 limit, 上限)`，下限 1；
- 请求没带 limit 时直接用上限；
- 请求 limit 超过上限时，返回里 `truncated` 为 `true`。

目前只有 `stock_analysis.get_daily_bars` 和 `stock_analysis.get_index_daily_bars` 声明了工具级上限（800，约三年交易日）。

详情类工具（`get_track_detail`、`get_stock_profile`、`get_researcher_profile`、`read_report_content`、`portfolio.get_overview`）不接受 limit，它们用各自的 `sections` / `history_limit` / `list_limit` 控制体积。

### 2.2 返回信封

所有工具都返回一个 JSON 对象，按底层 service 的返回类型分三种形态：

| 形态 | 触发条件 | 字段 |
|---|---|---|
| 分页 | service 返回 `Page`（含 items/total/limit/offset/has_more） | `items`、`total`、`limit`、`offset`、`has_more`、`count`、`duration_ms`、`truncated` |
| 列表 | service 返回 list | `items`（已截到 limit）、`count`、`limit`、`duration_ms`、`truncated` |
| 单体 | dict 结果和全部写入工具 | `data`、`duration_ms`、`truncated` |

- `count`：本次实际返回条数
- `duration_ms`：服务端执行耗时（毫秒）
- `truncated`：还有更多数据，或本次被 limit / `sections` / `history_limit` 裁剪过
- 详情类工具裁剪列表字段时，会在 `data` 里补 `{字段}_total` 给出原始条数，并把外层 `truncated` 置为 `true`

### 2.3 错误契约

调用失败时抛错，错误消息以机器可读前缀开头，客户端应据此决定是换工具还是换参数：

| 前缀 | 触发场景 |
|---|---|
| `[FORBIDDEN]` | 客户端未授权、工具不在 `allowed_tools`、工具未注册、工具读写类型与调用入口不符 |
| `[NOT_FOUND]` | 标的、赛道、组合、报告、研究员不存在，或报告文件缺失 |
| `[INVALID_ARGUMENT]` | 参数非法：未知 `sections`、未知 `window_type`、`source_module` 不在白名单、正文超限等 |
| `[INTERNAL]` | 其余服务端异常 |

**查不到对象一律抛 `[NOT_FOUND]`**，不会返回 `data: null`。

### 2.4 调用日志

每次调用无论成败都会写 MCP 调用日志：`client_name`、`tool_name`、`read_only`、`risk_level`、`sanitized_arguments`、`allowed_tools`、`service_name`、`duration_ms`、`status`、`result_count`、`result_size`、`truncated`；失败时另记原始的 `error_type`、`error_message`、`stack_trace`（记的是映射前的异常类型）。`markdown` 和 `content` 参数只记录字符数和字节数，不落原文。

## 3 工具总表

| 工具 | 读写 | 风险 | 返回形态 | 底层 service |
|---|---|---|---|---|
| `market_radar.search_source_items` | 只读 | low | 分页 | `market_radar.service.list_source_items_page` |
| `market_radar.import_sentiment_items` | 写入 | medium | 单体 | `market_radar.service.import_sentiment_items` |
| `market_radar.get_hotwords` | 只读 | low | 分页 | `market_radar.service.list_hotwords_page` |
| `market_radar.get_tag_trend` | 只读 | low | 列表 | `market_radar.service.tag_trend` |
| `track_discovery.list_tracks` | 只读 | low | 列表 | `track_discovery.service.list_tracks` |
| `track_discovery.get_track_detail` | 只读 | low | 单体 | `track_discovery.service.get_track_detail` |
| `stock_analysis.list_pool` | 只读 | low | 列表 | `stock_analysis.service.list_pool` |
| `stock_analysis.get_stock_profile` | 只读 | low | 单体 | `stock_analysis.service.get_stock_detail` |
| `stock_analysis.get_daily_bars` | 只读 | low | 列表 | `stock_analysis.service.list_cached_stock_daily_bars` |
| `stock_analysis.get_index_daily_bars` | 只读 | low | 列表 | `stock_analysis.service.list_cached_market_index_daily_bars` |
| `knowledge_base.get_researcher_profile` | 只读 | low | 单体 | `knowledge_base.service.get_researcher_profile_bundle` |
| `knowledge_base.list_notes` | 只读 | medium | 分页 | `knowledge_base.service.list_group_notes` |
| `knowledge_base.upload_research_feedback` | 写入 | medium | 单体 | `knowledge_base.service.upload_research_feedback` |
| `report_library.list_reports` | 只读 | low | 分页 | `report_library.service.list_reports_page` |
| `report_library.read_report_content` | 只读 | medium | 单体 | `report_library.service.resolve_report_path` |
| `report_library.upload_markdown_report` | 写入 | medium | 单体 | `report_library.service.create_markdown_report_file_and_index` |
| `portfolio.list_position_changes` | 只读 | low | 列表 | `portfolio.service.list_position_changes` |
| `portfolio.get_overview` | 只读 | low | 单体 | `portfolio.service.get_overview` |
| `portfolio.list_adjust_advice_reviews` | 只读 | low | 单体 | `portfolio.adjust_advice.list_adjust_advice_reviews` |

## 4 工具明细

### 4.1 market_radar.search_source_items

搜索已入库的信息流条目：新闻、公告、快讯、研报摘要等。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `q` | string \| null | 否 | `null` | 关键词，匹配标题和正文 |
| `source_name` | string \| null | 否 | `null` | 来源名称，精确匹配 |
| `source_type` | string \| null | 否 | `null` | 来源类型，精确匹配 |
| `important_only` | bool | 否 | `false` | 只看重要条目 |
| `tag_id` | int \| null | 否 | `null` | 按标签过滤 |
| `start_time` | string \| null | 否 | `null` | `YYYY-MM-DD` 或完整 ISO 时间，前者按当天零点 |
| `end_time` | string \| null | 否 | `null` | 同上 |
| `content_chars` | int | 否 | `300` | 正文截断字符数，`0` 表示返回全文 |
| `limit` | int | 否 | `50` | 受上限约束 |
| `offset` | int | 否 | `0` | 分页偏移 |

时间过滤按 `publish_time` 判断；`publish_time` 为空的条目回退用 `created_at`，不会被整段筛掉。

#### 应答内容

返回分页信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 信息流条目列表，按 `publish_time` 倒序、`id` 倒序 |
| `items[].id` | int | 条目 ID |
| `items[].source_type` / `source_name` | string | 来源类型与来源名称 |
| `items[].title` / `content` | string | 标题与正文 |
| `items[].source_url` | string \| null | 原始内容链接 |
| `items[].publish_time` / `created_at` | string \| null | 发布时间与入库时间 |
| `items[].related_type` / `related_id` | string \| int \| null | 关联对象类型与 ID |
| `items[].source_tags[]` | object[] | 来源标签；每项含 `id`、`source_item_id`、`tag_id`、`trigger_text`、`confidence`、`extractor`、`created_at`、`tag` |
| `items[].content_truncated` | bool | 仅正文被截断时出现，值为 `true` |
| `items[].content_length` | int | 仅正文被截断时出现，表示原始字符数 |

### 4.1.1 market_radar.import_sentiment_items

批量导入舆情，`items` 每批 1 到 200 条。每条必填 `platform`（`雪球` / `微博` / `知乎` / `股吧` / `X`）、`author`、`date`（YYYY-MM-DD）、`content`（最多保留 2000 字），可选 `important`（默认 `false`）。

`data` 返回新增数 `created`、重复数 `duplicated`、失败项 `failed`（从 0 开始的序号和原因）和条目 `ids`。查询 X 舆情时，向 `market_radar.search_source_items` 传入 `source_type="sentiment"` 和 `source_name="X"`。

### 4.2 market_radar.get_hotwords

查询市场雷达热词列表。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `status` | string \| null | 否 | `null` | 热词状态，如 `active` |
| `q` | string \| null | 否 | `null` | 名称模糊匹配 |
| `limit` | int | 否 | `50` | 受上限约束 |
| `offset` | int | 否 | `0` | 分页偏移 |

#### 应答内容

返回分页信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 热词列表，按 `name` 升序 |
| `items[].id` | int | 热词 ID |
| `items[].name` / `description` | string | 名称与描述 |
| `items[].status` | string | 热词状态 |
| `items[].tags[]` | object[] | 标签绑定，每项含 `tag`、`source`、`status` |
| `items[].created_at` / `updated_at` | string | 创建与更新时间 |

### 4.3 market_radar.get_tag_trend

按标签 ID 查热度趋势。`tag_id` 必须已知，不要猜。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `tag_id` | int | 是 | — | 标签 ID |
| `window_type` | string | 否 | `"7d"` | 统计窗口，取值 `24h` / `7d` / `30d`，非法值报 `[INVALID_ARGUMENT]` |
| `limit` | int | 否 | `50` | 取最近 N 条 |

**同一标签在三个窗口各有一条独立序列**，`heat_score` 量纲不同，跨窗口比较没有意义，所以必须按 `window_type` 取。

#### 应答内容

返回列表信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 该窗口最近 limit 条热度快照，按 `stat_time` 升序 |
| `items[].id` / `tag_id` | int | 快照 ID 与标签 ID |
| `items[].window_type` | string | 统计窗口 |
| `items[].stat_time` / `created_at` | string | 统计时间与创建时间 |
| `items[].trigger_count` / `source_count` | int | 触发次数与来源数量 |
| `items[].heat_score` / `avg_count` | number | 热度分与平均次数 |
| `items[].rank_no` | int \| null | 排名 |

### 4.4 track_discovery.list_tracks

查询赛道列表，用来拿到后续 `get_track_detail` 所需的 `track_id`。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `status` | string \| null | 否 | `null` | 赛道状态 |
| `q` | string \| null | 否 | `null` | 匹配名称、描述、当前观点 |
| `limit` | int | 否 | `50` | 受上限约束 |
| `offset` | int | 否 | `0` | 分页偏移 |

#### 应答内容

返回列表信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 赛道列表，按 `updated_at` 倒序、`id` 倒序 |
| `items[].id` | int | 赛道 ID |
| `items[].name` / `description` | string | 名称与描述 |
| `items[].status` / `stage` | string | 状态与阶段 |
| `items[].track_score` / `confidence_level` | number \| null | 赛道评分与置信度 |
| `items[].current_view` | string \| null | 当前观点 |
| `items[].created_at` / `updated_at` | string | 创建与更新时间 |
| `items[].tag` | object \| null | 绑定标签 |

### 4.5 track_discovery.get_track_detail

按赛道 ID 取详情。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `track_id` | int | 是 | — | 赛道 ID |
| `sections` | string[] \| null | 否 | `["stocks","notes","tags"]` | 可选 `materials` / `snapshots` / `stocks` / `notes` / `tags` / `heat`，未选中的整段不返回 |
| `list_limit` | int | 否 | `20` | 列表字段各自的条数上限 |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 返回条件 | 说明 |
|---|---|---|---|
| `data.track` | object | 始终 | 赛道基础信息，字段同 4.4 |
| `data.summary` | object | 始终 | 汇总信息，含 `tag_count`、`material_count`、`pending_material_count`、`high_importance_material_count`、`bound_stock_count`、`note_count`、`latest_heat_score`、`last_updated_at` |
| `data.latest_snapshot` | object \| null | 始终 | 最新分析快照 |
| `data.materials` | object[] | `sections` 含 `materials` | 赛道材料 |
| `data.analysis_snapshots` | object[] | `sections` 含 `snapshots` | 分析快照 |
| `data.stocks` | object[] | `sections` 含 `stocks` | 绑定标的 |
| `data.notes` | object[] | `sections` 含 `notes` | 用户笔记：打了该赛道 active 标签的知识笔记，分量高于材料；取最新 `list_limit` 条 |
| `data.tags` | object[] | `sections` 含 `tags` | 仅包含 active 标签绑定 |
| `data.heat_trends` | object[] | `sections` 含 `heat` | 热度趋势 |

`summary` 里的计数始终是全量口径，不受裁剪影响。赛道不存在抛 `[NOT_FOUND]`。

### 4.6 stock_analysis.list_pool

查询标的池，**这是拿 `stock_id` 的入口**。支持按证券代码、名称、拼音、简称模糊匹配。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `q` | string \| null | 否 | `null` | 关键词，匹配 `symbol`、`stock_code`、`stock_name`、`name_pinyin`、`name_abbr` |
| `limit` | int | 否 | `50` | 受上限约束 |

#### 应答内容

返回列表信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 标的池列表，按 `updated_at` 倒序 |
| `items[].id` | int | 标的池条目 ID |
| `items[].stock_id` | int | 标的主键 ID |
| `items[].status` / `source` / `reason` | string \| null | 状态、来源与入池原因 |
| `items[].track_ids` | int[] | 已绑定赛道 ID |
| `items[].tracks` | object[] | 已绑定赛道 |
| `items[].symbol` / `stock_code` / `stock_name` | string | 证券标识、代码与名称 |
| `items[].earnings_follow_up` | object \| null | 财报待研究提醒：`report_period`（YYYY-QN）、`publish_date`、`missing`（valuation / score / trend 中尚未跟上的项）；无提醒为 null |
| `items[].created_at` / `updated_at` | string | 创建与更新时间 |

注意 `id` 是标的池条目 ID，`stock_id` 才是 `get_stock_profile` 和 `get_daily_bars` 要的那个；`track_ids` 可以直接拿去调 `track_discovery.get_track_detail`。范围限定在标的池内，不覆盖全量股票主表。

### 4.7 stock_analysis.get_stock_profile

按标的 ID 取本地画像。**不要把证券代码当 `stock_id`**，缺 ID 先用 `stock_analysis.list_pool` 查。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `stock_id` | int | 是 | — | 标的主键 ID |
| `sections` | string[] \| null | 否 | `["score","valuation","tracks","notes"]` | 可选 `score` / `score_history` / `valuation` / `valuation_history` / `materials` / `disclosures` / `tracks` / `notes` / `tags`，未选中的整段不返回；历史序列必须显式选择 |
| `history_limit` | int | 否 | `20` | 各列表字段的条数上限，取值范围 1～100 |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 返回条件 | 裁剪方式或说明 |
|---|---|---|---|
| `data.stock` | object | 始终 | 含 `id`、`symbol`、`stock_code`、`stock_name`、`market`、`exchange`、`status`、`created_at`、`updated_at` |
| `data.pool` | object \| null | 始终 | 标的池条目，无则为 `null` |
| `data.summary` | object | 始终 | 含 `track_count`、`material_count`、`high_importance_material_count`、`note_count`、`last_updated_at` |
| `data.latest_score` | object \| null | `sections` 含 `score` | 不裁剪 |
| `data.score_history` | object[] | `sections` 含 `score_history` | 每日代表点，取最近 `history_limit` 条、时间升序 |
| `data.latest_valuation` | object \| null | `sections` 含 `valuation` | 不裁剪 |
| `data.valuation_history` | object[] | `sections` 含 `valuation_history` | 取最近 `history_limit` 条，原序为时间升序 |
| `data.materials` | object[] | `sections` 含 `materials` | 取最新 `history_limit` 条 |
| `data.disclosures` | object[] | `sections` 含 `disclosures` | 取最新 `history_limit` 条 |
| `data.tracks` | object[] | `sections` 含 `tracks` | 不裁剪 |
| `data.notes` | object[] | `sections` 含 `notes` | 用户笔记：打了该标的 active 标签的知识笔记，分量高于材料；取最新 `history_limit` 条 |
| `data.tags` | object[] | `sections` 含 `tags` | 取前 `history_limit` 条 |

`summary` 里的计数始终是全量口径。标的不存在抛 `[NOT_FOUND]`。

### 4.8 stock_analysis.get_daily_bars

读本地缓存的日 K，只读 `source=tushare`、`adj=qfq` 的数据，**不触发行情刷新**。`stock_id` 同样先用 `stock_analysis.list_pool` 查。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `stock_id` | int | 是 | — | 标的主键 ID |
| `start_date` | string \| null | 否 | `null` | `YYYY-MM-DD` |
| `end_date` | string \| null | 否 | `null` | `YYYY-MM-DD` |
| `limit` | int | 否 | `50` | 取最近 N 个交易日，本工具上限放宽到 800 |

#### 应答内容

返回列表信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 最近 limit 个交易日的日 K，最终按 `trade_date` 正序 |
| `items[].id` / `stock_id` | int | 行情记录 ID 与标的 ID |
| `items[].ts_code` | string | Tushare 证券代码 |
| `items[].trade_date` | string | 交易日期 |
| `items[].open` / `high` / `low` / `close` / `pre_close` | number | 开、高、低、收、昨收价 |
| `items[].change` / `pct_chg` | number | 涨跌额与涨跌幅 |
| `items[].vol` / `amount` | number | 成交量与成交额 |
| `items[].ma5` / `ma20` / `ma60` / `ma250` | number \| null | 各周期均线 |

超过 800 根请按日期分段取。标的不存在抛 `[NOT_FOUND]`。

### 4.8.1 stock_analysis.get_index_daily_bars

读本地缓存的大盘指数日 K，**不触发行情刷新**，供组合微操研判大盘中枢与整体仓位。沪深300、中证500、创业板指由任务 `stock_analysis.sync_market_index_daily_bars` 每个工作日 18:25 增量同步，缓存不足时补齐约三年；其余主要指数只有按需缓存的数据。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `index_code` | string | 否 | `"000300.SH"` | 只支持 `000001.SH`、`399001.SZ`、`399006.SZ`、`000688.SH`、`000300.SH`、`000905.SH`，大小写不敏感 |
| `start_date` | string \| null | 否 | `null` | `YYYY-MM-DD` |
| `end_date` | string \| null | 否 | `null` | `YYYY-MM-DD` |
| `limit` | int | 否 | `50` | 取最近 N 个交易日，本工具上限 800 |

#### 应答内容

返回列表信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 最近 limit 个交易日的指数日 K，按 `trade_date` 正序 |
| `items[].code` / `name` | string | 指数代码与名称 |
| `items[].trade_date` | string | 交易日期 |
| `items[].open` / `high` / `low` / `close` / `pre_close` | number | 开、高、低、收、昨收点位（指数不复权） |
| `items[].change` / `pct_chg` | number | 涨跌点数与涨跌幅 |
| `items[].vol` / `amount` | number | 成交量与成交额 |

均线不随指数日 K 下发，由调用方按收盘价自行计算。不支持的指数代码抛参数错误。

### 4.9 knowledge_base.get_researcher_profile

读研究员 profile，含简介、价值观、方法论三段正文。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `researcher` | string | 否 | `"标的评级师"` | 支持展示名、`researcher_code`，纯数字时按 ID 匹配 |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `data.id` | int | 研究员 ID |
| `data.researcher_code` / `display_name` | string | 研究员编码与展示名 |
| `data.status` | string | 状态 |
| `data.intro` / `soul` / `method` | string \| null | 简介、价值观与方法论正文 |
| `data.profile_path` / `profile_hash` | string \| null | Profile 路径与哈希 |
| `data.profile_content` | string \| null | Profile 完整内容 |
| `data.created_at` / `updated_at` | string | 创建与更新时间 |

研究员不存在抛 `[NOT_FOUND]`，`researcher` 为空抛 `[INVALID_ARGUMENT]`。微操外部任务预先使用 portfolio_001（组合微操大师）或 portfolio_002（组合趋势进攻师），平台不增加枚举工具。

### 4.9.1 knowledge_base.list_notes

按分组和创建日期查询有效笔记，须在客户端 `allowed_tools` 显式授权。

| 参数 | 说明 |
|---|---|
| `group_name` / `group_id` | 二选一。名称去首尾空格后精确匹配，多个有效分组同名时改用 ID。不存在或已归档抛 `[NOT_FOUND]`，参数非法抛 `[INVALID_ARGUMENT]`。 |
| `start_date` / `end_date` | 均必填，严格 `YYYY-MM-DD`，北京时间含首尾日。查单日传相同日期。 |
| `limit` / `offset` | 默认 50 / 0，受客户端上限约束。按 `created_at`、`id` 降序，`has_more` 为真时按实际 `count` 递增偏移。 |

返回分页信封，`items` 包含笔记 ID、标题、正文、分组、标签和创建、更新时间。分组内无标签的笔记也会返回。

### 4.10 knowledge_base.upload_research_feedback

受控写入。先把 Markdown 写进报告库，再建 `knowledge_research_feedback` 索引。必须显式加入 `allowed_tools`。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `title` | string | 是 | — | 报告标题 |
| `markdown` | string | 是 | — | 报告正文，上限 1MB，不能含空字节 |
| `researcher_code` | string \| null | 否 | `null` | 必须是已存在的研究员，否则 `[INVALID_ARGUMENT]` |
| `skill_name` | string \| null | 否 | `null` | 产出该报告的 Skill |
| `business_module` | string \| null | 否 | `null` | 决定报告落盘目录，必须在模块白名单内；为空按 `knowledge_base` |
| `source` | string | 否 | `"mcp"` | 目前只允许 `mcp` |
| `status` | string | 否 | `"received"` | 允许 `received` / `parsed` / `imported` |

模块白名单：`market_radar`、`track_discovery`、`stock_analysis`、`portfolio`、`knowledge_base`、`alert_center`、`report_library`。

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `data.feedback_id` | int | 研究反馈记录 ID |
| `data.report_id` / `report_path` | int / string | 报告 ID 与存储路径 |
| `data.title` | string | 报告标题 |
| `data.researcher_code` / `skill_name` | string \| null | 研究员编码与 Skill 名称 |
| `data.business_module` / `source` / `status` | string | 业务模块、来源与状态 |
| `data.content_size` | int | 正文字节数 |

### 4.11 report_library.list_reports

查报告库列表，用来拿 `read_report_content` 所需的 `report_id`。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `q` | string \| null | 否 | `null` | 标题模糊匹配 |
| `report_kind` | string \| null | 否 | `null` | 报告口径过滤，如 `market`、`track` |
| `limit` | int | 否 | `50` | 受上限约束 |
| `offset` | int | 否 | `0` | 分页偏移 |

#### 应答内容

返回分页信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 报告列表，按 `created_at` 倒序、`id` 倒序 |
| `items[].id` / `title` | int / string | 报告 ID 与标题 |
| `items[].report_type` / `source_module` | string | 报告类型与来源模块 |
| `items[].target_type` / `target_id` | string \| int \| null | 目标对象类型与 ID |
| `items[].summary` | string \| null | 报告摘要 |
| `items[].file_format` / `file_path` | string | 文件格式与路径 |
| `items[].generated_by` / `status` | string | 生成来源与状态 |
| `items[].publish_time` / `created_at` / `updated_at` | string \| null | 发布时间、创建时间与更新时间 |

### 4.12 report_library.read_report_content

按报告 ID 读正文。路径由服务端从索引解析，客户端不能指定任意路径。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `report_id` | int | 是 | — | 报告 ID |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `data.report_id` | int | 报告 ID |
| `data.title` | string | 报告标题 |
| `data.content` | string | 报告正文 |

报告记录或文件缺失抛 `[NOT_FOUND]`。

### 4.13 report_library.upload_markdown_report

受控写入。落盘到 `var/reports/{source_module}/YYYY-MM/mcp-upload-YYYYMMDD-HHMMSS.md`，同时建报告索引；客户端不能指定路径或文件名。必须显式加入 `allowed_tools`。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `title` | string | 是 | — | 报告标题，不能为空 |
| `source_module` | string | 是 | — | 归属模块，必须在白名单内（同 4.10），决定存储子目录 |
| `markdown` | string | 是 | — | 报告正文，上限 1MB，不能含空字节 |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `data.report_id` | int | 新建报告 ID |
| `data.title` / `source_module` | string | 报告标题与来源模块 |
| `data.file_path` | string | 相对 `var/` 的文件路径 |
| `data.status` | string | 报告状态 |
| `data.content_size` | int | 正文字节数 |

索引记录固定 `report_type=mcp_upload`、`file_format=md`、`generated_by=mcp`，`summary` 取正文第一段。

### 4.14 portfolio.list_position_changes

查询调仓记录，供组合复盘按时间段回看持仓变动。

**本系统不记录买卖成交流水。** 调仓的定义是个股持仓数量的变动，另记调仓价格和理由来源，不记手续费和税费；现金变化由现金校准（`portfolio_cash_flow` 的 `adjustment`）单独维护，两者不互相推导，不要拿调仓记录去推算现金。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `portfolio_id` | int \| null | 否 | `null` | 指定组合，留空为全部组合 |
| `researcher_code` | string \| null | 否 | `null` | 只返回明确关联该研究员建议的调仓 |
| `stock_id` | int \| null | 否 | `null` | 只看某个标的的调仓 |
| `start_date` | string \| null | 否 | `null` | `YYYY-MM-DD`，按调仓日期过滤 |
| `end_date` | string \| null | 否 | `null` | `YYYY-MM-DD` |
| `limit` | int | 否 | `100` | 本工具上限放宽到 200 |

#### 应答内容

返回列表信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `items[]` | object[] | 调仓记录，按 `change_date` 倒序、`id` 倒序 |
| `items[].id` / `portfolio_id` | int | 调仓记录 ID 与组合 ID |
| `items[].portfolio_name` | string | 组合名称 |
| `items[].stock_id` | int | 标的 ID |
| `items[].stock_code` / `stock_name` | string | 证券代码与名称 |
| `items[].quantity_before` / `quantity_after` | number | 调整前与调整后数量 |
| `items[].quantity_delta` | number | 数量变化，正数加仓、负数减仓 |
| `items[].change_date` / `created_at` | string | 调仓日期与记录创建时间 |
| `items[].price` | number \| null | 调仓价格；老记录和公司行为为空 |
| `items[].price_source` | string \| null | `manual` 手填的实际成交价；`estimated` 未填写、按调仓日收盘价估算 |
| `items[].reason_type` | string \| null | 理由来源：`ai_advice` AI建议、`personal` 个人判断、`fund_allocation` 资金调配、`corporate_action` 公司行为（送转、配股、打新中签）、`other` 其他；老记录为空 |
| `items[].researcher_code` / `researcher_name` | string \| null | 关联建议所属研究员，未关联保留空值 |
| `items[].advice_item_id` | int \| null | 关联的微操建议条目 ID，对应 `list_adjust_advice_reviews` 里 `reports[].items[].id` |
| `items[].advice_target_trade_date` / `advice_action` | string \| null | 关联建议的适用交易日与方向（`add`/`reduce`） |
| `items[].note` | string \| null | 调仓理由 |

新建持仓是 `0 → N`，清仓和删除持仓是 `N → 0`。

### 4.15 portfolio.get_overview

组合总览。`portfolio_id` 为空时返回全组合汇总。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `portfolio_id` | int \| null | 否 | `null` | 指定组合，留空为全部；指定的组合不存在抛 `[NOT_FOUND]` |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `data.scope` | string | `single` 或 `all` |
| `data.portfolio_id` | int \| null | 本次查询的组合 ID，全部时为 `null` |
| `data.portfolio_options` | object[] | 可选组合列表，含 `id`、`name`、`base_currency` 等 |
| `data.summary` | object | 汇总数据，含 `portfolio_count`、`position_count`、`position_market_value`、`cash_amount`、`total_value`、`day_pnl`、`day_pct`、`year_pnl` |
| `data.allocation_rows` | object[] | 持仓分布明细，含 `stock_id`、`stock_code`、`label`、`quantity`、`market_value`、`previous_market_value`、`day_pnl`、`current_price`、`quote_time` |
| `data.pie_items` | object[] | `allocation_rows` 中市值大于 0 的非汇总行 |

行情不可用时 `day_pnl`、`day_pct` 可能为 `null`。

### 4.16 portfolio.list_adjust_advice_reviews

微操研究员出报告前读取的历史建议与系统事后评估。评估由任务 `portfolio.evaluate_adjust_advice` 按固定口径回写，本工具只读。

| 参数 | 类型 | 是否必填 | 默认 | 说明 |
|---|---|---|---|---|
| `portfolio_id` | int \| null | 否 | `null` | 留空返回全部报告；指定组合时只返回绑定该组合的报告（不含全部组合口径的报告）；组合不存在抛 `[NOT_FOUND]` |
| `researcher_code` | string \| null | 否 | `null` | 按研究员编码筛选 |
| `start_date` / `end_date` | string \| null | 否 | `null` | 按适用交易日包含首尾筛选；开始晚于结束报错 |
| `aggregate_only` | bool | 否 | `false` | 仅取全部组合合计口径，不能与 portfolio_id 同时指定 |
| `limit` | int | 否 | `10` | 返回最近几份报告（按适用交易日倒序），统计不受它限制 |

#### 应答内容

返回单体信封。

| 字段路径 | 类型 | 说明 |
|---|---|---|
| `data.rules` | string | 评估口径说明 |
| `data.summary` | object | 筛选范围内概况：`report_count`、`advice_count`（增持减持条数）、`executed_count`（明确采纳或部分采纳条数）、`tracked_count`（已到适用日或已关联的增减持条数）、`pending_count`（尚无 20 日判定）、`alert_count` |
| `data.reports[]` | object[] | 最近的微操报告，含 `id`、`portfolio_id`、`report_id`、`researcher_code`、`researcher_name`、`portfolio_name`、`data_as_of_date`、`target_trade_date`、`has_opportunity`、`continuity_note`、`cash_ratio_before`、`cash_ratio_after` |
| `data.reports[]` 大盘字段 | — | `market_regime`（uptrend / range / downtrend）、`market_risk`、`target_stock_ratio_low`、`target_stock_ratio_high`、`position_direction`（add / reduce / hold）、`market_view`（报告原样，含中枢、乖离分位、说明）；老报告为 `null` |
| `data.reports[].items[]` | object[] | 每只持仓的建议：`stock_id`、`stock_code`、`stock_name`、`action`、`rating`、`quantity`、`price_low`、`price_high`、`primary_signal_code`、`value_zone`、`long_trend`、`bias60_pct`、`core_logic`、`history_note`、`risk_level`、`primary_risk_code`、`risk_summary` |
| `data.reports[].items[]` 评估字段 | — | `trigger_status`（touched / not_touched / n_a）、`execution_status`（executed / partial / not_executed）、`executed_quantity`、`base_price`、`return_5d`、`return_20d`、`return_60d`、`benchmark_return_20d`、`verdict`（correct / wrong / neutral）、`risk_verdict`（hit / miss）；收益未到期为 `null`；执行字段只表示明确采纳，未关联为 not_executed，查询不回写旧缓存 |
| `data.signal_stats.by_signal[]` | object[] | 按 `action` + `signal_code` 汇总：`samples`、`correct`、`wrong`、`neutral`、`win_rate`、`avg_effect_20d` |
| `data.signal_stats.by_category[]` | object[] | 按 `action` + `category`（value / allocation / risk / timing / trend / event）汇总，字段同上 |
| `data.risk_stats[]` | object[] | 按 `risk_code` 汇总 warning 及以上警示：`samples`、`hits`、`hit_rate` |
| `data.market_review.rows[]` | object[] | 最近报告的大盘判断：`researcher_code/researcher_name`、上面的大盘字段 + `value_zone`、`stock_ratio_before/after`、沪深300 `index_return_5d/20d/60d`、`verdict`、`counted`（同组合、研究员连续同方向只算第一份） |
| `data.market_review.stats[]` | object[] | 筛选范围内按 `market_regime` + `direction` 汇总：`samples`、`correct`、`wrong`、`win_rate`、`avg_effect_20d` |

胜率只统计价格触及区间的增持、减持；同组合、同研究员连续多份报告对同一标的的同方向未采纳建议只算一次。所有统计在过滤后计算，不受明细 limit 限制；researcher_options 为页面筛选选项，不新增研究员枚举工具。

## 5 ID 从哪来

按 ID 取数的工具都要求真实主键，不允许猜，也不能把证券代码当 `stock_id`。各类 ID 的获取路径：

| ID | 入口 | 说明 |
|---|---|---|
| `stock_id` | `stock_analysis.list_pool` | 主入口，支持代码、名称、拼音、简称模糊匹配 |
| `stock_id` | `track_discovery.get_track_detail` → `stocks[].stock_id` | 间接，限已绑定该赛道的标的 |
| `stock_id` | `portfolio.get_overview` → `allocation_rows[].stock_id` | 间接，限当前持仓 |
| `track_id` | `track_discovery.list_tracks` → `items[].id` | 主入口，支持 `q` 关键词 |
| `track_id` | `stock_analysis.list_pool` → `items[].track_ids` | 顺带拿到，标的已绑定的赛道 |
| `tag_id` | `market_radar.search_source_items` → `items[].source_tags[].tag_id` | 目前没有独立的标签查询工具 |
| `tag_id` | `market_radar.get_hotwords` → `items[].tags[].tag.id` | 同上 |
| `tag_id` | `track_discovery.list_tracks` → `items[].tag.id` | 赛道绑定的标签 |
| `tag_id` | `stock_analysis.get_stock_profile` → `tags[].tag.id` | 标的绑定的标签，需要 `sections` 里带上 `tags` |
| `report_id` | `report_library.list_reports` → `items[].id` | 主入口，支持标题关键词 |
| `portfolio_id` | `portfolio.get_overview` → `portfolio_options[].id` | 不传则返回全组合汇总 |
| `portfolio_id` | `portfolio.list_position_changes` → `items[].portfolio_id` | 顺带拿到，含组合名 |
| `portfolio_id` | `portfolio.list_adjust_advice_reviews` → `reports[].portfolio_id` | 顺带拿到 |

`tag_id` 只服务 `market_radar.get_tag_trend` 一个工具，暂不单独开列表入口：热词、赛道、标的的返回里都会带出各自绑定的标签，而热度趋势的典型问法本来就是围绕热词，`market_radar.get_hotwords` 支持 `q` 关键词，两步即可拿到。若以后确有“按标签名直接查趋势”的固定场景，更合适的做法是给 `get_tag_trend` 增加 `tag_name` 参数由服务端解析，而不是把语言层的 `tag` 全表暴露给外部 client。

## 6 约束提醒

- 默认工具均为只读；两个写入工具（`knowledge_base.upload_research_feedback`、`report_library.upload_markdown_report`）只做受控入库，模块名走白名单、正文 1MB 上限、拒绝空字节，不允许任意路径或任意文件。
- MCP 层不绕过业务模块直接写库，全部经各模块 service；返回裁剪只做在 MCP 包装层（`projection.py`），业务 service 的返回结构对 Web 和 H5 保持不变。
- 详情类工具默认返回精简集，材料、公告、笔记、标签、历史序列都要用 `sections` 显式索取，避免一次把外部上下文打满。
- 详情类工具需要真实主键 ID，缺 ID 时先用对应的列表或搜索工具查，不要猜 ID，也不要把证券代码当 `stock_id`。
- 返回内容以中文为主，客户端按 UTF-8 解码。
- 新增工具必须同时登记 `registry.TOOL_REGISTRY`（`read_only`、`risk_level`、`service_name`，需要放宽条数时加 `max_result_limit`）、`server.MCP_TOOL_DESCRIPTIONS` 和 `_register_tools`，否则执行期会因未注册被拒。
