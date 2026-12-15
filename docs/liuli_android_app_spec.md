# 琉璃 Android App 技术规格

> 首次制定：2026-07-10
>
> 最后更新：2026-10-09（系统 1.0.1：记调仓）
>
> 当前版本：v9.0
>
> 产品形态：原生 Android 薄壳 + 独立手机 H5
>
> 系统基线：`docs/liuli_system_spec.md`
>
> 默认服务器：`http://115.29.176.240:5174/`

## 0. 当前架构基线

- 在 `invest_assistant/ui/android/h5` 建立与桌面 Web 绝对隔离的 React + Vite + TypeScript 手机 H5。
- Android 仅保留系统安全区、固定五项底栏、单 WebView、服务器持久化、加载失败页和报告文件打开。
- 登录、二级导航、五个业务模块、普通详情、报告和设置全部由 H5 实现。
- 服务端口固定为 `8000 API｜5173 桌面 Web｜5174 手机 H5`，H5 由独立 Vite 进程从 5174 根路径提供。
- 不新增、不修改任何 REST 接口或数据库。

## 1. 产品定位

唯一用户是“专业投资者 + IT 极客”型个人用户：

- 需要高信息密度、明确来源、准确时间和快速跳转，不需要投资教学或大众化引导。
- 能理解服务器地址、接口错误、缓存、分页和手动重试。
- 接受侧载 APK、HTTP 个人服务器和截图驱动的快速 UI 迭代。
- 手机端业务组合独立于桌面 Web，不把桌面六模块页面直接缩小后塞入手机。

首版只支持 Android 16、小米 17、手机竖屏和手势导航。服务器加载 H5，因此联网冷启动是正常前提；WebView 缓存仅作为尽力而为的辅助，不承诺完整业务离线可用。

## 2. 工程与隔离边界

### 2.1 目录

```text
invest_assistant/ui/android/
├── app/                         # 原生 Android 薄壳
│   └── src/main/java/com/liuli/app/
│       ├── MainActivity.kt
│       ├── core/common/         # DataStore
│       ├── core/design/         # 原生底栏主题
│       └── hybrid/              # 五模块与 URL 模型
└── h5/                          # 独立手机 H5 工程
    ├── public/                  # H5 自有 Logo
    ├── src/
    │   ├── api/
    │   ├── app/
    │   ├── components/
    │   ├── native/
    │   ├── pages/
    │   ├── types/
    │   └── utils/
    └── tests/
```

绝对隔离规则：

1. H5 不导入 `invest_assistant/ui/web/src` 的组件、类型、样式、路由或 API Client。
2. H5 拥有独立 `package.json`、锁文件、TypeScript 配置、测试和构建产物。
3. 桌面 Web 不依赖 H5 源码。
4. 两套前端只共享同一组后端 REST 契约和 Logo 视觉，不共享前端实现。
5. H5 不向 `invest_assistant/ui/web/public` 写入产物；5173 和 5174 在源码、依赖、静态资源及运行进程上保持隔离。

### 2.2 技术栈

原生薄壳：

- Kotlin 1.9.24
- Jetpack Compose + Material 3
- Android WebView
- DataStore
- OkHttp（仅报告文件下载）
- FileProvider

独立 H5：

- React 18
- Vite 5
- TypeScript
- React Router HashRouter
- TanStack Query
- ECharts Core 按需图表
- React Markdown（仅报告）
- Vitest、Testing Library、Playwright
- 自建移动 CSS Token 和组件，不引入桌面 Ant Design

## 3. 原生 Android 外壳

### 3.1 固定底部导航

底部固定五项：

1. 看板
2. 资讯
3. 笔记
4. 待办
5. 我的

底栏内容高 `56dp`，额外消费系统手势导航安全区。底栏 Surface 必须覆盖包括手势安全区在内的完整底部区域，浅色为纯白、深色为纯黑，不得露出 Scaffold 背景。图标和文字均由同一个 Compose 组件绘制，位置不受 H5 滚动和业务页面影响。

显示规则：

- H5 登录页：隐藏。
- 五个根页面：显示。
- 资讯、笔记、待办等普通详情：显示。
- 报告列表：显示。
- Markdown 报告阅读：隐藏。

### 3.2 单 WebView

- App 只创建一个 WebView，不为五个模块创建五个 WebView。
- 默认直接加载 `${server}`，默认值为 `http://115.29.176.240:5174/`。
- 原生底栏通过 JS 事件切换 HashRouter 路由，不重新加载 H5。
- H5 同时向原生层发布当前路由是否可内部返回；Android 系统返回键与 H5 顶部返回键走同一路由回退。普通详情优先回来源页，直接打开详情时回所属根页，只有五个根页允许系统退出 App。
- WebView 开启 JavaScript 和 DOM Storage，关闭文件访问和内容访问。
- 当前 H5 Origin 的页面、资源和 `/api/` 留在 WebView；其他 Origin 的链接交给系统浏览器。

### 3.3 加载失败

主文档加载失败时隐藏底栏并显示最小原生失败页：

- 当前服务器地址。
- 保存并重试。
- 恢复默认服务器。

修改服务器后 DataStore 保存新地址并重建 WebView。服务器加载模式不提供原生业务离线页。
升级时若 DataStore 中仍是旧公网默认值 `http://115.29.176.240:5173/`，原生层按
新默认值 5174 读取；其他用户自定义地址不迁移。

### 3.4 报告文件

H5 报告页通过桥接请求原生下载。原生从 WebView `localStorage` 读取当前 Token，通过 OkHttp 下载到应用报告缓存，再使用 FileProvider 打开或分享。

## 4. H5 路由与原生桥接

### 4.1 路由

```text
/login
/dashboard
/news
/news/:id
/notes
/notes/:id
/tasks
/tasks/suggestions/:id
/tasks/alerts/:id
/me
/reports
/reports/:id
/portfolio/trade/new
```

实际地址使用 HashRouter，例如：

```text
http://115.29.176.240:5174/#/news
```

### 4.2 JS Bridge

H5 可调用：

```text
LiuliNative.setNavigationState(section, showBottomBar)
LiuliNative.setTheme(mode)
LiuliNative.setServer(url)
LiuliNative.openDownloadedFile(url, filename)
LiuliNative.logout()
```

原生切换模块时向 H5 派发：

```text
liuli:navigate { section }
```

H5 是路由真相来源；每次路由变化必须同步当前父模块和底栏显隐。

## 5. H5 视觉系统

### 5.1 根页面统一骨架

五个根模块必须使用同一个 `MobilePageFrame`：

- H5 顶部从原生状态栏安全区下方开始。
- 页面顶部区域与 `SecondaryNavigation` 均固定为 `36px`，不保留额外顶部内边距。
- 不使用外边框或单项圆角背景。
- 选中项为蓝色文字、较高字重和 `2px` 短下划线。
- 浅色状态栏安全区和导航固定为连续纯白背景，深色固定为连续纯黑背景。
- 所有模块正文从同一垂直坐标开始。

色彩限定为白、灰、蓝、黑。红、绿、橙只用于涨跌和风险语义，禁止出现默认紫色。

### 5.2 页面密度

- 页面水平边距 `12px`。
- 卡片间距 `10px`。
- 普通卡片圆角 `10px`，笔记卡片圆角 `12px`。
- 笔记和资讯的列表正文、编辑正文及详情正文统一为 `14px`；标签、来源和时间使用 `11–12px`。
- 点击控件目标高度通常不低于 `44px`。
- H5 不重复显示无价值的原生模块标题栏。
- 根页面、详情、卡片和编辑器必须限制在视口宽度内；长链接、长标签和连续字符必须换行，不允许产生页面级横向滚动。

### 5.3 根页面横向手势

- 看板、资讯、笔记和待办的内容区统一使用 `HorizontalTabPager`，二级导航保持固定。
- 内容跟随手指移动；水平位移超过 `60px` 且明显大于垂直位移时，以约 `220ms` 动画吸附到相邻页，否则回弹。
- 点击二级导航也必须经过同一 Pager 吸附流程，不允许直接替换内容；动画距离以内容容器实际宽度计算。
- Pager 只挂载当前页及相邻页，页面数据继续由 TanStack Query 缓存，禁止一次触发全部资讯筛选请求。
- 保存并恢复每个 Tab 的纵向滚动位置。
- 输入框、编辑弹层和已发生横向溢出的分组导航不参与页面切换；分组导航未溢出时允许滑动换组。
- “我的”只有一个二级项，不执行滑动切换；普通详情页不接入根页面手势。

## 6. 五个模块

### 6.1 看板

二级导航：

```text
今日｜组合｜标的｜赛道｜市场
```

支持点击与左右滑动。根页面查询保留五分钟缓存，刷新失败时 TanStack Query 保留旧数据。标的详情和赛道详情例外：每次进入都在后台重新请求（先显示缓存再替换），研究报告导入后重进即可看到新数据。

- 今日：现有 `/api/console/workbench-today` 只读返回的全部主要指数（固定两位小数）、组合表现（点击直达组合页签），以及重要资讯、未读预警、最新报告和最近笔记；手机端不提供行情刷新。
- 组合：对齐 Web 组合看板，支持所有/单组合切换，显示总市值、持仓市值、现金余额、年度盈亏、今日表现、标的市值占比和 180 天组合市值曲线。后端 `day_pct` 已是百分数，手机端不得再次乘以 100。
  - 页面自上而下：指标区、今日表现、标的组合、标的热力图、最近调仓、组合选择卡片（标题样式与其他卡片一致）。右下角白底悬浮胶囊“+ 记调仓”（与笔记页“+ 写笔记”同款）只在组合页签显示。
  - "最近调仓"取最近 5 条，"全部"视图跨组合，组合名与标的名同一行显示，过长截断。
  - 悬浮“+ 记调仓”按钮进入 `/portfolio/trade/new`（单组合视图带 `portfolio_id`），该页隐藏底栏，返回回到看板组合页，所选组合保留。
  - 记录页按"标的 / 交易 / 记录"分卡片，选中标的后才展开后两张；填本次成交股数（不填调整后总数），输入后实时显示调整后持股；方向为买入 / 卖出 / 清仓（未持有时只能买入）；成交价（留空按收盘价估算）和日期直接显示；理由来源不含公司行为；同步现金默认打开；"下一步"吸底，不可用时按钮文字显示原因（如"请选择标的"）。持仓列表显示代码、仓位占比和股数。
  - 确认页按 `/api/portfolios/{id}/dashboard` 的最新持仓和现金估算仓位、现金占比变化，提交走增量接口 `POST /api/portfolios/{id}/trades`。
- 标的：直接展示标的池（默认重点跟踪分组），单次最多拉取 100 条，整页三列连续竖滑，不设卡片翻页格与底部材料切换。
  - 标的详情的最新评级采用赛道同款细圆横条，条尾以深蓝实心和浅蓝描边表示增减，右侧显示本期分数和灰色差值。
- 赛道：直接展示赛道库，保留当前分组和排序；赛道库按全部、跟踪中、候选分组，不设底部材料切换。
  - 赛道库与标的池左右外侧留白均为每侧 16px；卡片右上保留评级与 T 档，中间两行核心判断，底部一行展示阶段、综合分和短/中/长期判断。
  - 单按钮循环切换评分→热度→短期→中期→长期；热度按资金热度档位 T0→T4，各周期按偏强→中性→偏弱→待验证，缺值最后，同档或同方向按综合分、名称排序。
- 市场：信息量、标签量和 `type=all` 的 24 小时热度排行。

### 6.2 笔记

- 二级导航直接显示“全部”和服务端笔记分组，可点击、左右滑动切换；分组较多时导航本身可横向滚动。
- “编辑分组”固定在二级导航最右侧，点击打开管理面板，不参与筛选、选中状态和 Pager 顺序。
- 支持编辑分组、新增分组和归档分组。
- 列表采用 Flomo 式短文本卡片，不显示派生标题和 `note_type`。
- 新增和编辑均为纯文本，不提供 Markdown、图片、语音和本地草稿。
- 编辑 textarea 使用软换行并禁止内部横向滚动；长 URL 和连续字符不得产生页面级横向滚动条。
- 笔记、待办和标的与赛道详情共用卡片，正文下方一行显示时间、分组和标签，待办笔记另标明外部来源。
- 笔记新增（`+ 写笔记`）和组合调仓（`+ 记调仓`）共用 40px 白底全圆角悬浮胶囊（复用 `--float-shadow` 阴影，外层保留 48px 触控高度）。
- 提交失败时保留当前输入面板内容并允许重试。
- 详情支持归档和删除；两项操作均须二次确认，调用既有软状态变更接口，成功后返回笔记列表并刷新缓存。

### 6.3 资讯

二级导航：

```text
全部｜舆情｜重要｜材料｜公告
```

现有接口参数映射：

- 舆情：`source_type=sentiment`（支持按作者筛选）
- 重要：`important_only=true`
- 材料：底部固定浮动胶囊切换 `标的｜赛道`（默认 `标的`，会话内记忆），分别读取 `/api/stock-analysis/materials` 与 `/api/track-discovery/materials`（每页 20 条，按发布时间 `material_time` 倒序）；列表按北京自然日展示吸顶日期横栏，右侧显示后端按日真实汇总的总条数、利好数与利空数；从此处进入材料详情时底栏保持高亮“资讯”。
- 公告：`source_type=announcement`

资讯采用日期吸顶、左侧时间轨道和节点的 7×24 时间线。二级 Tab 支持点击和左右滑动；分页每次读取 30 条；切换筛选时通过 `AbortSignal` 取消旧请求，旧结果不得覆盖新筛选结果；按 ID 去重并保存 TanStack Query 缓存。模块路由继续使用 `/news`。

### 6.4 待办

二级导航：

```text
AI 推荐词｜待处理报告｜预警事件
```

待办根路由为 `/tasks`，默认显示 AI 推荐词，第三项“预警事件”内部使用“全部｜未读｜已处理”紧凑筛选；现有 `/api/alerts/events` 没有状态参数，因此按现有分页加载后在客户端筛选。若当前已加载页没有目标状态但服务端仍有后续页，按单请求顺序继续渐进加载，直到找到结果或到达末页，禁止显示假空态或发起并行重复请求。预警详情路由为 `/tasks/alerts/{id}`。

详情支持现有标记已读和已处理接口，不增加处理备注字段。

“AI 推荐词”仅展示待审核列表并支持分页，不提供搜索、新增、已通过和已拒绝列表。卡片采用与看板、资讯一致的字号和高密度移动布局；点击卡片进入 `/tasks/suggestions/{id}` 独立审核详情页，不使用长按操作或审核弹窗。详情页仅展示推荐词、推荐理由和审核表单，支持设置最终标签词，并绑定市场热词、赛道或已有标的；标的必须从股票主数据搜索结果中选择。推荐词数据依次从路由状态、TanStack Query 列表缓存和 `sessionStorage` 读取，全部缺失时返回待办列表，不新增详情接口。

详情页“通过”和“拒绝”均直接调用现有单条接口，不弹确认窗口；成功后刷新列表并返回 `/tasks`，失败则保留详情和输入。列表加载区提供“一键拒绝”，点击后不弹确认窗口，立即对当前已加载到按钮上方的待审核推荐词按顺序逐条调用现有拒绝接口；单条失败不得阻断后续请求，完成后显示实际成功和失败条数，操作期间禁止重复提交。不新增批量接口。

“待处理报告”是知识库研究回流在手机端的处理入口，只显示已收到、能识别为可导入类型且尚未导入的报告，列表读取 `GET /api/knowledge/research-feedback?pending_import=true`。可导入判定（状态为 received、带报告、标题解析出标的评级报告/标的估值报告/趋势研究）留在后端，手机端不得复刻解析规则，也不新增聚合接口。

卡片展示报告标题、报告类型、研究员编号和回流时间，并提供“阅读｜导入｜删除”三个操作：阅读跳转已有报告阅读页 `/reports/{report_id}`，不新建阅读器；导入调用 `POST /api/knowledge/research-feedback/{id}/import`，成功后刷新列表并显示一行轻量结果提示，失败时显示后端 detail 原文；删除必须先弹底部确认层二次确认，确认后调用 `DELETE /api/knowledge/research-feedback/{id}`，只删回流记录，报告仍保留在报告库。确认层挂载到 `document.body`，避免横滑分页容器的 transform 影响 fixed 定位。

AI 推荐词、待处理报告和预警事件三个页面均支持顶部下拉刷新；分页列表刷新时回到第一页，不重拉已翻出的全部页。

### 6.5 我的

二级导航显示单项“设置”，保持与其他模块相同的 `36px` 顶部结构。

- 账号取自 `/api/auth/me`，只显示真实 `username`，不使用 `display_name` 覆盖登录账号。
- 不显示设备、BU 或硬编码 brian。
- 支持浅色、深色和跟随系统。
- 支持服务器地址、报告中心、修改密码、退出和版本信息。
- 报告中心底部固定复用 `float-bar` 悬浮胶囊分段控制器，按“全部／市场／赛道／标的／组合”筛选，默认全部；通过 `/api/reports` 的 `report_kind` 参数查询对应类型，全部不传该参数。控制器位于原生主导航上方，列表底部留出空间避免遮挡；从“我的”进入时底栏保持高亮“我的”；加载、空列表及失败状态均可切换类型。

## 7. 登录、鉴权与网络

- H5 调用现有 `POST /api/auth/login`。
- Token 保存于当前 H5 Origin 的 `localStorage`，Key 为 `liuli.mobile.auth.token`。
- 所有 API 请求附带 `Authorization: Bearer <token>`。
- 401 清除 Token、派发未授权事件并回到 H5 登录页。
- 请求默认同源访问 `/api`，不依赖桌面 Web API Client。
- Android 不保存业务 Token；更换服务器 Origin 后自然要求重新登录。

## 8. REST API 映射

| 页面 | 现有接口 |
| --- | --- |
| 登录/账号/密码 | `/api/auth/login`、`/api/auth/me`、`/api/auth/change-password` |
| 今日主要指数（只读例外） | `/api/console/workbench-today` |
| 市场看板 | `/api/market-radar/overview`、`/api/market-radar/rankings` |
| 资讯 | `/api/market-radar/source-items`、`/api/market-radar/source-items/{id}` |
| 赛道看板 | `/api/track-discovery/dashboard` |
| 标的看板 | `/api/stock-analysis/dashboard` |
| 组合看板 | `/api/portfolios/overview`、`/api/portfolios/value-snapshots` |
| 笔记与分组 | `/api/knowledge/notes`、`/archive`、`DELETE /api/knowledge/notes/{id}`、`/api/knowledge/note-groups` |
| 待办-预警 | `/api/alerts/events`、`/read`、`/handle` |
| 待办-待处理报告 | `/api/knowledge/research-feedback?pending_import=true`、`/{id}/import`、`DELETE /api/knowledge/research-feedback/{id}` |
| 待办-AI 推荐词 | 待审核 `/api/market-radar/ai-tag-suggestions`、`/approve`、`/reject`，以及热词、赛道和股票搜索接口 |
| 报告 | `/api/reports`、`/api/reports/{id}`、`/content` |

除只读 GET `/api/console/workbench-today` 外，禁止调用其他 `/api/console/*`；禁止调用行情刷新接口，也禁止为手机端新增聚合接口、筛选参数或数据库字段。

## 9. 构建与部署

### 9.1 H5 本地开发

```powershell
cd invest_assistant/ui/android/h5
npm.cmd install
npm.cmd run dev
```

本地开发与服务器常驻端口均为 `5174`。本地开发使用 `npm run dev`；Linux
服务器先执行 `npm run build`，再使用 `npm run serve` 从 `dist` 提供生产包。
生产服务对文本资源启用 Brotli/Gzip，并给带哈希的 `/assets/` 设置一年
`immutable` 缓存；`index.html` 保持可重新验证。
H5 的 `/api` 默认代理到本机
`http://127.0.0.1:8000`；需要临时改用其他 API 时，可在启动前设置
`VITE_API_PROXY_TARGET`。开发和生产预览使用同一代理配置。

### 9.2 H5 构建验证与运行

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

构建结果只保留在 H5 自身 `dist`，不复制到桌面 Web。Linux 5174 必须返回
带哈希的 `/assets/` 生产资源，响应中不得包含 `/@vite/client` 或 React Refresh。

根目录 `start.bat` 和 `start.sh` 分别启动 API 8000、桌面 Web 5173 和手机
H5 5174。Windows 使用独立 H5 开发窗口；Linux 构建 `dist` 后使用
内置 Node 压缩静态服务，并通过 `var/run/h5.pid` 与
`var/logs/h5.log` 管理 H5 进程。`stop.bat` 和 `stop.sh` 同时停止三个端口，
Linux 停止脚本还通过 PID、命令模式和端口执行兜底清理。

`start_ubuntu_pg.sh` 只负责设置 PostgreSQL 环境并调用 `start.sh`，不重复维护
H5 启动逻辑。首次运行若 H5 依赖不存在，启动脚本自动安装依赖。服务器需要开放
TCP 5174，并一次性删除旧的 `invest_assistant/ui/web/public/mobile` 目录。

### 9.3 Android 构建

```powershell
$env:JAVA_HOME='D:\env\android\jbr'
$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"
cd invest_assistant/ui/android
.\gradlew.bat testDebugUnitTest lintDebug assembleDebug
```

## 10. 测试与验收

H5 自动化：

- 五模块顺序、看板 Tab 顺序和父模块映射。
- 资讯筛选参数、预警本地筛选、AI 推荐词详情审核和无确认顺序批量拒绝。
- API Query、Token Header 和 401。
- JS Bridge 缺失时的浏览器兼容。
- 登录、资讯根页统一二级导航、待办根页与详情路由、报告隐藏底栏。
- 顶部返回、Android 系统返回、直接打开详情时的所属根页兜底。
- 笔记归档/删除和组合百分比口径。
- TypeScript 类型检查和生产构建。

Android 自动化：

- 5174 根地址生成，不拼接 `/mobile/`。
- 五项底栏顺序与路由。
- 登录和报告阅读底栏显隐规则。
- `testDebugUnitTest`、`lintDebug`、`assembleDebug`。

视觉验收：

- 日常视觉调试固定使用 H5 浏览器手机视口，不再启动 Android 模拟器反复调样式。
- 基准视口为 `393 × 852 CSS px`，同时检查浅色和深色五个根模块。
- 二级导航顶部、总高和正文起点完全一致。
- 页面 `scrollWidth` 不得大于视口宽度；长链接、长标签和连续字符不得撑宽笔记页面。
- 笔记和资讯的主文字计算字号均为 `14px`。
- 顶部、正文、空态和加载态均可触发根页面左右切换，纵向滚动和输入区域不得误触发。
- 原生底栏只做静态编译和桥接模型验证；最终真机安装时确认它不随 H5 滚动、不与内容重叠，且手势安全区与底栏保持同一纯白或纯黑背景。
- 普通详情保留底栏，报告阅读隐藏底栏。
- 笔记纯文本、资讯时间线、待办筛选和 admin 账号展示符合本规格。

本阶段不运行数据库测试、不修改数据库，也不新增或修改后端接口。
