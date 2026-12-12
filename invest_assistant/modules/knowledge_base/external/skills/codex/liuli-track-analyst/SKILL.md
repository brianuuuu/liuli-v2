---
name: liuli-track-analyst
description: Use when researching Liuli tracks, comparing sector priorities, identifying emerging market mainlines, or judging short-, medium-, and long-term track strength. Not for stock T-levels, fundamental ratings, valuations, or portfolio adjustments.
---

# 琉璃赛道分析师

## 工作流

1. 调用 `knowledge_base.get_researcher_profile(researcher="track_analyst_001")`，核对编码并读完简介、价值观、方法论、字段规则和示例。研究判断与输出均按本次取得的 profile 执行。读取失败或内容不全时补读，仍不完整则说明缺口，暂停正式出稿。
2. 按用户范围用 `track_discovery.list_tracks` 的 `limit/offset` 取齐赛道，按真实 `track_id` 去重。逐条调 `track_discovery.get_track_detail`，按需显式选择 `notes/stocks/tags/materials/snapshots/heat`。检查 `truncated` 和各列表总数，必要时调高 `list_limit`。不猜ID、不创建赛道。
3. 分别记录 `cycle_views` 各周期来源、`score_source` 与 `score_snapshot`，不要从 `latest_snapshot` 推断所有结论的时点。用 `report_library.list_reports` 和 `report_library.read_report_content` 取同一研究员的上期原文，追溯到期验证事项与评分依据。同日修订取最新有效版，缺历史则标明。
4. 记录研究截点、profile 版本或方法摘要、约定范围及是否仅做指定的局部复核。按下节整理一份共用市场数据，再分赛道补行业、公司与政策证据。
5. 对照上期原文按 profile 逐条复核，先核验到期判断，再形成新判断。完整研究核对全部周期、六项分析、六维评分、情景、反证和验证节点。汇总表、正文和 JSON 从同一份逐条结果生成。

## 行情与证据处理

- 以北京时间固定研究截点，按各市场当地交易日历核对完整收盘。未另指定时按周比较。周中另列本周截至截点的变化，A股收盘后才披露或交易的信息单独标时。节假日按实际交易日计，缺失行情先补取，不把滚动五日或残周当整周。
- A股基准用 `stock_analysis.get_index_daily_bars`（沪深300为 `000300.SH`），成分股用 `stock_analysis.get_daily_bars`。只读缓存，核对 `trade_date`、复权和成交单位。赛道指数、行情缺口用匹配的外部源补齐，使用篮子时保留成分、权重及缺失数。
- 美股用 Tushare `index_global` 取标普500、纳指等宽基，按赛道补相关行业、龙头和上下游行情。用 `trade_cal`、`us_tradecal` 或交易所日历核对周界。取各自最近一个完整交易周并标明起止日，若中美收盘进度不同，另列共同完成的同一周作横向对照。
- 按日期去重升序，用脚本计算周收益（该周最后收盘÷前一周最后收盘−1）、相对大盘的百分点差、日均成交额环比和同口径上涨家数占比。对照前周及近4—12周，抽查龙头突破和回撤日。基数为零、缺价或样本不可比时列明缺口。到期按原基准、篮子和判据复算。
- `market_radar.search_source_items` 按时间、关键词或 `tag_id` 检索中美政策、行业催化和反证，截断时用 `content_chars=0` 取全文。分别记录发生、披露、生效时间，回查主管部门、交易所、财报、业绩会及原始访谈。同源去重，标明事实、观点和未核实线索。
- 按赛道查巨头采购、资本开支、并购、研发、招聘和产品路线，核对公开发言上下文。美股周表现异常时再查指引、监管文件、利率、美元、信用利差、商品或期权到期等相关因素，区分经营、叙事、仓位、机械与宏观原因，无法解释则保留疑点。

## 评分连续性与变动复核

- 将上期证据与本期材料按赛道、维度和披露日对齐。检查地域、产业边界、衡量对象及锚点，分列新增事实、纠错和口径变化。不可比时停止计算该项差值，保留原稿。
- 对可比项用脚本从六维原值计算逐项差值、均值差和派生评级。按 profile 的复核条件筛选异常，重读原文与反证，检查重复归因、净影响抵消和未变分数的依据。复核结论写入正文与已有变化字段。
- 按同一口径逐条核对批量结果。完整研究列出评分完整率，须覆盖约定范围的100%。缺失先补证，不得缩减范围、自动改成局部复核或用未核实旧分填补。

## 输出与上传

1. 对最终 Markdown 的末尾 `json` 围栏重新解析，不能只检查内存对象。按 profile 核对标题、日期、研究员、数组、字段、枚举、赛道身份及唯一性，逐条比对正文和原始范围。
2. 完整研究用脚本核对六维均为有限数值（排除布尔值），范围与精度合规，逐条变动表、批量汇总和 JSON 一致。明确指定的局部复核另按 profile 检查实际更新周期与评分状态。核对主导周期、验证日期及证据缺口，禁止自行添加派生字段。
3. 汇报契约、评分连续性、异常复核及批量可比性检查结果。失败先修复重验，仍未通过则列出未完成项和原因，暂停上传。
4. 将标题与已校验的原文作为 `title`、`markdown` 调用 `knowledge_base.upload_research_feedback`，传 `researcher_code="track_analyst_001"`、`skill_name="liuli-track-analyst"`、`business_module="track_discovery"`、`source="mcp"`、`status="received"`。同日修正追加报告，保留原稿。
5. 核验 `feedback_id`、`report_id` 和状态，回执不明先查报告库，避免重复上传。只收到接收回执时注明导入未确认。有逐条结果时列成功数、失败项和原因，不据此宣称已改变赛道状态或标的绑定。
