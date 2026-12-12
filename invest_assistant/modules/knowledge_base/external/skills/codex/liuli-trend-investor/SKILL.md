---
name: liuli-trend-investor
description: Use when reviewing the Liuli stock pool, identifying market mainlines, forecasting future price trends, assessing position, remaining upside and duration, assigning T0–T5 priorities, or proposing stock-pool group changes.
---

# 琉璃趋势投资者

## 一、读取研究员

先调用 `knowledge_base.get_researcher_profile(researcher="trend_001")`，核对编码并读完简介、价值观、方法论、报告要求和 JSON 示例。判断、排序与输出均按本次取得的 profile 执行。读取失败或不完整时补读，仍有缺失则说明原因，不用本地副本替代或生成正式评级。

## 二、研究步骤与 MCP 来源

按实时签名调用工具。默认覆盖标的池，用户指定标的或赛道时按指定范围执行，横向比较的参照股不自动纳入评级。

| 步骤 | 工作与必要产出 | MCP 来源 |
|---|---|---|
| 1. 建立基线 | 取得证券代码、`stock_id`、当前分组和 `track_ids`。按代码与ID核对去重，返回数量达到 `limit` 时调高上限重查，无法确认完整性就标明范围 | `stock_analysis.list_pool`，支持 `q`、`limit` |
| 2. 取上期原文 | 按同一研究员与标的取最近有效报告及本期到期的原始判断。分别查单股与批量报告，按正文代码定位，同日修订取最后有效版。提取旧T、价格基准、期限、验证条件和当时名单 | `report_library.list_reports` 用 `limit/offset` 翻页，再用 `report_library.read_report_content` 读正文 |
| 3. 对齐赛道 | 按真实ID关联赛道和笔记，分别取 `cycle_views` 的判断及来源日期、`score_source` 和 `score_snapshot`。核对上期后新增证据，保留待验证和未覆盖的区别 | `track_discovery.list_tracks`、`track_discovery.get_track_detail`，按需取 `notes/stocks/tags/materials/snapshots/heat` |
| 4. 批量核对行情 | 按下节一次整理大盘、美股、赛道行情及中美政策变化。按标的匹配基准和个股日K，计算本期变化，复核到期判断 | `stock_analysis.get_index_daily_bars`、`stock_analysis.get_daily_bars` 及外部行情源 |
| 5. 核实公司 | 逐股读取评分、估值、材料、公告、赛道与用户笔记，检查 `truncated` 和各列表总数，必要时调高 `history_limit`。对照同赛道替代者核实业务敞口 | `stock_analysis.get_stock_profile`，显式传 `sections` 包含 `score/valuation/materials/disclosures/tracks/notes` |
| 6. 补证与评级 | 按 profile 初筛全范围，重点复核新增受益者、可能调级者、高等级中的透支风险及入选候选。用户要求逐股展开时逐一完成适用步骤。用下节来源查催化、反证和预期差 | `market_radar.get_hotwords`、`market_radar.get_tag_trend`、`market_radar.search_source_items` 及外部原文 |
| 7. 汇总 | 逐股对齐原假设、验证进展和本期调整。按 profile 复核评级门槛、情景与排序，区分研究范围、实际覆盖和未定级项，从同一份结果生成正文与 JSON | 复用前述结果，按第四节校验上传 |

## 三、行情与补充证据

### 处理行情

- 固定北京时间研究截点。日K缓存只读，不触发更新。核对最新完整 `trade_date`、成交单位和复权方式，优先同口径前复权。日线去重升序，补足20／60日比较所需的前收盘，重点股取120—250日或完整平台。缓存过期或缺失时用外部源补足，不拼接不同复权口径。
- A股宽基默认用沪深300（`000300.SH`），按需补风格指数及赛道指数或固定篮子。美股用 Tushare `index_global` 取标普500、纳指，按公司敞口补相关行业和龙头。按 `trade_cal`、`us_tradecal` 或交易所日历核对各地收盘和假期。
- 未另指定时按周比较，取最近一个完整交易周、前一周及近4—12周。分别标明中美市场的起止日，跨市场对照取共同完成的同一周。周中进展、A股收盘后的美股信息分列。缺行情先补证，不能用最新一晚、滚动五日或不完整周代替整周。
- 脚本按市场计算周收益（该周最后收盘÷前一周最后收盘−1）和日均成交额环比。同区间算个股减赛道、赛道减大盘的收益差（百分点），结合 MA5／20／60、换手、回撤、20／60日相对表现定位平台与突破。停牌、缺价、零分母或口径不一致时标记缺口。
- 到期复核从原报告提取名单、基准日、窗口和判据，按同一复权序列计算，保留缺失项及原因。单列未到期、无可比基准和尚未触发条件的判断，不能把本期名单代入历史。

### 市场叙事与预期

按期间检索中美关系变化、行业催化和公司证据，区分消息发布、实际发生与生效时间。重点赛道、T0／T1候选和Top 5主动核对下列相关来源，已有原文可复用。

| 来源 | 工具或入口 | 用途 |
|---|---|---|
| 外部新闻、研报、专家访谈 | Bigdata `search`、`fetch`；公司识别用 `find_securities` | 新叙事、催化、产业链验证、分析师预期与反方观点 |
| 媒体情绪 | Bigdata `bigdata_sentiment_tearsheet`，先用 `find_securities`取得实体ID | 媒体关注和情绪变化；遵守工具的完整呈现要求，不能冒充投资者社区情绪 |
| 社区评论、大V文章与社论 | 可用社区MCP或网页检索，按需浏览可访问原文；如雪球、股吧、微博、知乎、公开公众号 | 观察市场在交易什么、争议焦点、叙事扩散与拥挤信号 |
| 事实核验 | 交易所/公司公告、业绩会、官方政策和产业资料 | 验证评论中的订单、业绩、政策等事实主张 |

- 资讯按关键词、`tag_id` 和时间筛选，正文截断时用 `content_chars=0` 取全文。按原始出处与日期去重，记录作者、链接、发布时间和关键论据，标注事实、观点与传闻。
- 比较上期叙事与本期分歧，对照消息前后相对大盘和板块的反应。仅有摘要时换源查原文，仍不可得则记录缺口。不假设 Bigdata 覆盖A股社区，不杜撰评论或情绪分数。

## 四、交付前检查与上传

1. 核对基础名单、上期对照和本期覆盖。逐股检查当前阶段、未来方向与期限、验证节点、失效条件及缺口。对照 profile 检查正式等级依据、重点情景、分组和相对排序，候选与正式评级分开。
2. 从最终 Markdown 末尾的 `json` 围栏重新解析数组。按 profile 逐条验证标题日期、实际行情日、身份与唯一性、字段、类型、字数、枚举和空值。将代码与ID对回原始名单，检查正文、JSON 和实际排名范围一致，排查待验证误填中性、缺失数据冒充完整覆盖。
3. 校验失败先修复重验。无可评级对象时仍按 profile 交付缺口报告，明确无可导入项。校验通过后将 `title`、完整 `markdown` 原样提交 `knowledge_base.upload_research_feedback`，传 `researcher_code="trend_001"`、`skill_name="liuli-trend-investor"`、`business_module="stock_analysis"`、`source="mcp"`、`status="received"`。不重复调用报告上传接口。
4. 核对返回的 `feedback_id`、`report_id` 和状态。回执不明先查报告库，避免重复上传。失败时交付报告并明确未上传原因。仅收到接收回执时说明导入未确认，有逐条结果时核对成功数、失败项及原因。
5. 研究反馈与业务写回分别核验。只有用户授权且有适用工具时才执行额外写回，核验实际结果。没有回执不声称已更改评级、排名或分组。
