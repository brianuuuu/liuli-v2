import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("mobile card elevation", () => {
  it("keeps ordinary content cards flat while floating actions remain elevated", () => {
    const styles = readFileSync("src/styles.css", "utf8");
    const lightTheme = styles.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(lightTheme).toMatch(/--shadow:\s*none;/);
    expect(styles).toMatch(/\.floating-button\s*\{[^}]*min-height:\s*48px;[^}]*color:\s*var\(--blue\);/s);
    expect(styles).toMatch(/\.floating-button__surface\s*\{[^}]*height:\s*40px;[^}]*border-radius:\s*999px;[^}]*background:\s*var\(--panel\);[^}]*box-shadow:\s*var\(--float-shadow\);/s);
    expect(styles).toMatch(/\.portfolio-dashboard-mobile\s*\{[^}]*padding-bottom:\s*48px;/s);
    expect(styles).toMatch(/\.notes-page \.note-list\s*\{[^}]*padding-bottom:\s*48px;/s);
  });

  it("renders notes as a continuous divided list on the page background", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.note-list\s*\{[^}]*gap:\s*0;[^}]*background:\s*transparent;/s);
    expect(styles).toMatch(/\.note-card\s*\{[^}]*padding:\s*12px 14px;[^}]*border:\s*0;[^}]*border-radius:\s*0;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s);
    expect(styles).toMatch(/\.note-card \+ \.note-card\s*\{[^}]*border-top:\s*1px solid var\(--border\);/s);
    expect(styles).toMatch(/\.note-card-meta\s*\{[^}]*display:\s*flex;[^}]*gap:\s*8px;/s);
    expect(styles).toMatch(/\.note-card p\s*\{[^}]*margin:\s*0;[^}]*font-weight:\s*500;[^}]*line-height:\s*1\.62;/s);
    expect(styles).toMatch(/\.note-card-group,\s*\.note-card-tags\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
    expect(styles).toMatch(/\.note-card-group\s*\{[^}]*border-radius:\s*999px;[^}]*background:\s*rgba\(/s);
    expect(styles).toMatch(/\.note-card-group::before\s*\{[^}]*border-radius:\s*999px;[^}]*background:\s*var\(--note-group-dot\);/s);
    expect(styles).toMatch(/:root\[data-theme="dark"\] \.note-card-group\s*\{[^}]*background:\s*rgba\(/s);
    for (const tone of ["amber", "teal", "violet", "coral", "olive", "plum"]) {
      expect(styles).toMatch(new RegExp(String.raw`\.note-card-group\[data-group-tone="${tone}"\]\s*\{[^}]*--note-group-dot:`));
      expect(styles).toMatch(new RegExp(String.raw`:root\[data-theme="dark"\] \.note-card-group\[data-group-tone="${tone}"\]\s*\{[^}]*--note-group-dot:`));
    }
  });

  it("renders the market, track, and stock dashboard content directly on the page background", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.dashboard-flat-section\s*\{[^}]*padding:\s*0 var\(--dashboard-flat-inset\);[^}]*border:\s*0;[^}]*border-radius:\s*0;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;[^}]*overflow:\s*visible;/s);
    // 轮廓线去掉：白底压灰底已经分层，卡片之间靠 .page-stack 的间距撑开。
    expect(styles).toMatch(/\.section-card\s*\{[^}]*border:\s*0;[^}]*background:\s*var\(--panel\);/s);
    expect(styles).toMatch(/\.metric\s*\{[^}]*border:\s*0;[^}]*background:\s*var\(--panel\);/s);
    // 分隔线留下：卡片内部分行没有底色差可依靠，线是唯一在干活的东西。
    expect(styles).toMatch(/\.settings-row\s*\{[^}]*border-bottom:\s*1px solid var\(--border\);/s);
    expect(styles).toMatch(/\.stock-profile__metrics\s*\{[^}]*border-top:\s*1px solid var\(--border\);/s);
    // --dashboard-page-gutter 是页框左右内边距的副本，页框一改这里必须同步，否则底部切换器会错位。
    const frameGutter = styles.match(/\.mobile-page-frame__content\s*\{[^}]*padding:\s*\d+px (\d+px)/s)?.[1];
    const declaredGutter = styles.match(/--dashboard-page-gutter:\s*(\d+px);/)?.[1];
    expect(frameGutter).toBeDefined();
    expect(declaredGutter).toBe(frameGutter);
    expect(styles).toMatch(/\.dashboard-flat-section \.pool-card\s*\{[^}]*background:\s*var\(--panel\);/s);
  });

  it("keeps the note editor usable when the visual viewport shrinks", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.note-editor textarea\s*\{[^}]*min-height:\s*calc\(3 \* 1\.7em \+ 30px\);/s);
  });

  it("keeps the mobile content surface full-height across WebView viewport implementations", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.mobile-page-frame__content\s*\{[^}]*min-height:\s*calc\(100vh - var\(--top-nav-height\)\);[^}]*min-height:\s*calc\(100dvh - var\(--top-nav-height\)\);[^}]*min-height:\s*calc\(var\(--app-height,\s*100dvh\) - var\(--top-nav-height\)\);/s);
    expect(styles).toMatch(/\.mobile-page-frame__content \.pull-to-refresh__content > \.empty-state\s*\{[^}]*padding-bottom:\s*calc\(var\(--app-height,\s*100dvh\) \* 0\.16\);/s);
  });

  it("keeps every secondary menu fixed above short and long content", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/:root\s*\{[^}]*--top-nav-height:\s*44px;/s);
    expect(styles).toMatch(/\.mobile-page-frame\s*\{[^}]*padding-top:\s*var\(--top-nav-height\);/s);
    expect(styles).toMatch(/\.mobile-page-frame__top\s*\{[^}]*height:\s*var\(--top-nav-height\);/s);
    expect(styles).toMatch(/\.mobile-page-frame__top\s*\{[^}]*position:\s*fixed;[^}]*top:\s*0;[^}]*right:\s*0;[^}]*left:\s*0;/s);
  });

  it("lets pager pages claim horizontal gestures that start on their surrounding surface", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.horizontal-tab-pager-surface\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*touch-action:\s*pan-y;/s);
    expect(styles).toMatch(/\.horizontal-tab-pager-surface > \.horizontal-tab-pager\s*\{[^}]*flex:\s*1 0 auto;/s);
    expect(styles).toMatch(/\.mobile-page-frame__content > \.horizontal-tab-pager > \.horizontal-tab-pager__page\s*\{[^}]*display:\s*flex;[^}]*min-height:\s*calc\(var\(--app-height,\s*100dvh\) - var\(--top-nav-height\) - 40px\);[^}]*flex-direction:\s*column;/s);
    expect(styles).toMatch(/\.mobile-page-frame__content > \.horizontal-tab-pager > \.horizontal-tab-pager__page--current\s*\{[^}]*flex:\s*1 0 auto;/s);
    expect(styles).toMatch(/\.mobile-page-frame__content \.pull-to-refresh__content > \.empty-state\s*\{[^}]*flex:\s*1 0 auto;/s);
    expect(styles).toMatch(/html\.horizontal-tab-pager-document,\s*html\.horizontal-tab-pager-document body\s*\{[^}]*touch-action:\s*pan-y;/s);
    expect(styles).toMatch(/\.horizontal-tab-pager\s*\{[^}]*contain:\s*layout paint;/s);
    expect(styles).toMatch(/\.horizontal-tab-pager\.is-dragging \.horizontal-tab-pager__page,\s*\.horizontal-tab-pager\.is-settling \.horizontal-tab-pager__page\s*\{[^}]*will-change:\s*transform;/s);
    expect(styles.match(/will-change:\s*transform;/g)).toHaveLength(1);
    // 位移与归位动画由组件写到每张页上，不能再走会被整棵子树继承的 CSS 变量
    expect(styles).not.toMatch(/--pager-drag-x/);
    expect(styles).not.toMatch(/--pager-settle-duration/);
  });

  it("keeps the suggestion list actions symmetric as borderless filled buttons", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.suggestion-list-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/s);
    expect(styles).toMatch(/\.suggestion-list-actions \.load-more\s*\{[^}]*background:\s*var\(--panel\);/s);
    expect(styles).toMatch(/\.reject-loaded-button\s*\{[^}]*background:\s*var\(--panel\);[^}]*color:\s*#dc2626;/s);
    expect(styles).not.toMatch(/\.suggestion-list-actions \.load-more\s*\{[^}]*border:/s);
    expect(styles).not.toMatch(/\.reject-loaded-button\s*\{[^}]*border:/s);
  });

  it("allows the composer to scroll inside the visual viewport", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.composer-backdrop\s*\{[^}]*bottom:\s*auto;/s);
    expect(styles).toMatch(/\.composer-sheet\s*\{[^}]*max-height:\s*100%;[^}]*overflow-y:\s*auto;/s);
  });

  it("drops the target portfolio ring now that the treemap carries position weights", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).not.toMatch(/\.portfolio-refresh/);
    expect(styles).not.toMatch(/\.donut-chart|\.portfolio-allocation|\.mini-chart/);
  });

  it("keeps the portfolio treemap full-width and in normal document flow", () => {
    const styles = readFileSync("src/styles.css", "utf8");
    const treemapRule = styles.match(/\.portfolio-treemap\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(treemapRule).toMatch(/width:\s*100%;/);
    expect(treemapRule).toMatch(/min-width:\s*0;/);
    // 接近正方形才切得出方块，小仓位也放得下名字；随宽度缩放，宽屏封顶
    expect(treemapRule).toMatch(/aspect-ratio:\s*1 \/ 1;/);
    expect(treemapRule).toMatch(/max-height:\s*420px;/);
    expect(treemapRule).not.toMatch(/position:\s*(fixed|sticky|absolute)/);
    expect(styles).toMatch(/\.portfolio-treemap__canvas\s*\{[^}]*pointer-events:\s*none;/s);
    expect(styles).toMatch(/\.portfolio-treemap__hit\s*\{[^}]*border-radius:\s*8px;/s);
  });

  it("keeps page pull refresh scoped and out of permanent layout flow", () => {
    const styles = readFileSync("src/styles.css", "utf8");
    const rootRule = styles.match(/\.pull-to-refresh\s*\{([^}]*)\}/)?.[1] ?? "";
    const indicatorRule = styles.match(/\.pull-to-refresh__indicator\s*\{([^}]*)\}/)?.[1] ?? "";
    const contentRule = styles.match(/\.pull-to-refresh__content\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(rootRule).toMatch(/position:\s*relative;/);
    expect(indicatorRule).toMatch(/position:\s*absolute;/);
    expect(indicatorRule).toMatch(/height:\s*40px;/);
    expect(indicatorRule).not.toMatch(/position:\s*(fixed|sticky)/);
    expect(contentRule).toMatch(/transform:\s*translate3d\(0,\s*0,\s*0\);/);
    expect(styles).not.toMatch(/--pull-distance/);
    expect(styles).toMatch(/\.pull-to-refresh__spinner\s*\{[^}]*animation:\s*pull-to-refresh-spin \.8s linear infinite;/s);
    expect(styles).toMatch(/\.recent-trade\s*\{[^}]*grid-template-columns:\s*40px minmax\(0, 1fr\) auto 86px;/s);
    expect(styles).toMatch(/\.recent-trade em\s*\{[^}]*white-space:\s*nowrap;/s);
  });

  it("market ranking filters share one floating pill with a divider between the two groups", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    // 底部浮动工具栏一套规则：胶囊、白底、阴影不描边，左右算回内容列；选中态走浅蓝底。
    expect(styles).toMatch(/\.float-bar\s*\{[^}]*position:\s*fixed;[^}]*right:\s*calc\(var\(--dashboard-page-gutter\) \+ var\(--dashboard-flat-inset\)\);[^}]*bottom:\s*10px;[^}]*left:\s*calc\(var\(--dashboard-page-gutter\) \+ var\(--dashboard-flat-inset\)\);[^}]*border-radius:\s*999px;[^}]*background:\s*var\(--panel\);[^}]*box-shadow:\s*var\(--float-shadow\);/s);
    expect(styles).not.toMatch(/\.float-bar\s*\{[^}]*border:\s*1px solid/s);
    expect(styles).toMatch(/\.float-bar button\.is-active\s*\{[^}]*background:\s*var\(--blue-soft\);[^}]*color:\s*var\(--blue\);/s);
    expect(styles).toMatch(/\.float-bar__divider\s*\{[^}]*flex:\s*0 0 1px;[^}]*background:\s*var\(--border\);/s);
    // 两组不再各套一条灰色轨道
    expect(styles).not.toMatch(/\.market-ranking-filters/);
    expect(styles).toMatch(/\.market-filter-stack,\s*\.news-materials-stack\s*\{[^}]*padding-bottom:\s*62px;/s);
    expect(styles).toMatch(/@media \(max-width:\s*359px\)\s*\{[\s\S]*?\.float-bar button\s*\{[^}]*font-size:\s*12px;/s);
  });

  it("keeps ranking movement compact and right aligned", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.market-ranking-metrics\s*\{[^}]*display:\s*grid;[^}]*flex:\s*0 0 auto;[^}]*min-width:\s*78px;[^}]*justify-items:\s*end;/s);
    expect(styles).toMatch(/\.market-ranking-movement\s*\{[^}]*display:\s*flex;[^}]*font-size:\s*10px;[^}]*white-space:\s*nowrap;/s);
    expect(styles).toMatch(/\.market-ranking-movement--up\s*\{[^}]*color:\s*#dc2626;/s);
    expect(styles).toMatch(/\.market-ranking-movement--down\s*\{[^}]*color:\s*#16a34a;/s);
  });

  it("keeps pool cards borderless and pins the stock view segments in a floating bar at the bottom", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.pool-card-grid\s*\{[^}]*gap:\s*8px;[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/s);
    expect(styles).toMatch(/\.pool-card\s*\{[^}]*min-height:\s*72px;[^}]*justify-content:\s*center;[^}]*border-radius:\s*10px;/s);
    // 卡片不画描边：白底压在页面灰底上已经分层，边框只留 1px 透明占位给按压态和翻页格。
    expect(styles).toMatch(/\.pool-card\s*\{[^}]*border:\s*1px solid transparent;/s);
    expect(styles).not.toMatch(/\.pool-card\s*\{[^}]*border:\s*1px solid var\(--border\);/s);
    expect(styles).toMatch(/\.pool-card:active\s*\{[^}]*background:\s*var\(--blue-soft\);/s);
    expect(styles).not.toMatch(/\.pool-card:active\s*\{[^}]*border-color:/s);
    expect(styles).toMatch(/\.pool-card strong\s*\{[^}]*color:\s*var\(--text\);[^}]*font-size:\s*13px;[^}]*font-weight:\s*600;/s);
    expect(styles).toMatch(/\.pool-card span\s*\{[^}]*color:\s*var\(--muted\);[^}]*font-size:\s*11px;[^}]*font-variant-numeric:\s*tabular-nums;/s);
    expect(styles).not.toMatch(/\.pool-card em\s*\{/s);
    // 标的池整页连续滚动，不再保留卡片翻页格样式。
    expect(styles).not.toMatch(/\.pool-card--pager/);
    // 角标独占代码下面一行，不再绝对定位压在文字上，因此文字也不需要预留任何槽位。
    expect(styles).not.toMatch(/\.pool-card strong\s*\{[^}]*padding-right:/s);
    expect(styles).not.toMatch(/\.pool-card span\s*\{[^}]*padding-right:/s);
    expect(styles).not.toMatch(/\.pool-card--slot-/s);
    // 角标行恒定占一行高：没有角标的卡片也不会把名称抬上去，同一行文字才对得齐。
    expect(styles).toMatch(/\.pool-card \.pool-card__badges\s*\{[^}]*min-height:\s*16px;[^}]*margin-top:\s*4px;[^}]*gap:\s*3px;/s);
    expect(styles).not.toMatch(/\.pool-card \.pool-card__badges\s*\{[^}]*position:\s*absolute;/s);
    expect(styles).not.toMatch(/\.pool-card__badge--trend\s*\{/s);
    expect(styles).toMatch(/\.pool-card__badge\s*\{[^}]*min-width:\s*16px;[^}]*height:\s*16px;[^}]*font-size:\s*9px;[^}]*line-height:\s*16px;/s);
    // 三个维度共用一套档位配色，颜色只编码强弱；各维度不再有自己的一套色。
    for (const tier of ["strong", "mid", "weak"]) {
      expect(styles).toMatch(new RegExp(String.raw`\.pool-card__badge--tier-${tier}\s*\{[^}]*background:[^;}]+;[^}]*color:[^;}]+;`, "s"));
      expect(styles).toMatch(new RegExp(String.raw`:root\[data-theme="dark"\] \.pool-card__badge--tier-${tier}\s*\{`, "s"));
    }
    expect(styles).not.toMatch(/\.pool-card__badge--space-/s);
    expect(styles).not.toMatch(/\.pool-card__badge--trend-T\d/s);
    // 只有强档带色，且用品牌蓝：红色留给涨跌和新财报红点。中档中性灰底，弱档更浅的实底。
    expect(styles).toMatch(/\.pool-card__badge--tier-strong\s*\{[^}]*background:\s*var\(--blue-soft\);[^}]*color:\s*var\(--blue\);/s);
    expect(styles).toMatch(/\.pool-card__badge--tier-mid\s*\{[^}]*background:\s*#eef1f5;/s);
    expect(styles).toMatch(/\.pool-card__badge--tier-weak\s*\{[^}]*background:\s*#f4f6f9;/s);
    expect(styles).not.toMatch(/\.pool-card__badge--tier-weak\s*\{[^}]*box-shadow:/s);
    // 排序按钮不是分组，推到状态行尾单独成一档。
    expect(styles).toMatch(/\.pill-segments button\.pool-sort-toggle\s*\{[^}]*margin-left:\s*auto;/s);
    // 视图切换器 portal 到 body，继承不到页框与看板内容的两层内缩，必须显式算回同一条内容列。
    expect(styles).toMatch(/\.float-bar\s*\{[^}]*position:\s*fixed;[^}]*border-radius:\s*999px;/s);
    // 浮层不描边，改用阴影说明层级；--shadow 恒为 none，浮层另开 --float-shadow，两个主题都要有。
    expect(styles).not.toMatch(/\.stock-view-bar\s*\{/s);
    expect(styles).toMatch(/:root\s*\{[^}]*--float-shadow:[^;}]+;/s);
    expect(styles).toMatch(/:root\[data-theme="dark"\]\s*\{[^}]*--float-shadow:[^;}]+;/s);
    expect(styles).not.toMatch(/\.stock-view-stack\s*\{/s);
    expect(styles).not.toMatch(/\.track-view-stack\s*\{/s);
    expect(styles).not.toMatch(/\.float-bar\s*\{[^}]*position:\s*sticky;/s);
  });

  it("标的详情档案卡与状态徽章", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.stock-profile\s*\{[^}]*border-radius:\s*10px;[^}]*background:\s*var\(--panel\);/s);
    expect(styles).not.toMatch(/\.stock-profile\s*\{[^}]*border:/s);
    expect(styles).toMatch(/\.stock-profile__tracks span\s*\{[^}]*background:\s*var\(--chip-bg\);/s);
    expect(styles).toMatch(/\.stock-profile__head\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between;/s);
    expect(styles).toMatch(/\.stock-profile__head h2\s*\{[^}]*font-size:\s*19px;[^}]*text-overflow:\s*ellipsis;/s);
    expect(styles).toMatch(/\.stock-profile__metrics\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\);[^}]*border-top:\s*1px solid var\(--border\);/s);
    expect(styles).toMatch(/\.stock-status--focused\s*\{[^}]*background:\s*var\(--blue-soft\);[^}]*color:\s*var\(--blue\);/s);
    expect(styles).not.toMatch(/\.stock-head\s*\{/s);
    expect(styles).not.toMatch(/\.stock-detail-score-head\s*\{/s);
  });

  it("renders material cards as one compact continuous list everywhere", () => {
    const styles = readFileSync("src/styles.css", "utf8");

    expect(styles).toMatch(/\.material-list\s*\{[^}]*display:\s*grid;[^}]*gap:\s*0;/s);
    expect(styles).toMatch(/\.material-card \+ \.material-card\s*\{[^}]*border-top:\s*1px solid var\(--border\);/s);
    expect(styles).toMatch(/\.material-card__entity\s*\{[^}]*min-width:\s*0;/s);
    expect(styles).toMatch(/\.material-card__entity strong\s*\{[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
    // 看板和两个详情页共用同一条摘要截断规则，详情页不再整段铺开。
    expect(styles).toMatch(/\.material-card p\s*\{[^}]*-webkit-line-clamp:\s*2;/s);
    expect(styles).not.toMatch(/\.detail-material\s*\{/s);
    expect(styles).toMatch(/\.material-direction--positive\s*\{[^}]*color:\s*#dc2626;/s);
    expect(styles).toMatch(/\.material-direction--negative\s*\{[^}]*color:\s*#16a34a;/s);
    expect(styles).toMatch(/\.material-direction--neutral\s*\{[^}]*color:\s*var\(--muted\);/s);
    expect(styles).toMatch(/\.material-day\s*\{[^}]*position:\s*sticky;[^}]*top:\s*var\(--top-nav-height\);/s);
    expect(styles).toMatch(/\.material-day__stat--positive\s*\{[^}]*color:\s*#dc2626;/s);
    expect(styles).toMatch(/\.material-day__stat--negative\s*\{[^}]*color:\s*#16a34a;/s);
  });
});
