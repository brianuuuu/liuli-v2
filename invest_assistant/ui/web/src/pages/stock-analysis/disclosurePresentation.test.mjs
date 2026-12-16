import assert from "node:assert/strict";
import test from "node:test";

import {
  disclosureParseStatusLabel,
  disclosureReportPeriod,
  disclosureSourceLabel,
  disclosureTypeLabel,
  filterDisclosures,
  isPeriodicDisclosure
} from "../../../../shared/disclosurePresentation.ts";

test("公告类型、来源、解析状态中文化且仅定期报告显示报告期", () => {
  assert.equal(disclosureTypeLabel("annual_report"), "年报");
  assert.equal(disclosureTypeLabel("interim_report"), "半年报");
  assert.equal(disclosureTypeLabel("quarterly_report"), "季报");
  assert.equal(disclosureTypeLabel("announcement"), "公告");
  assert.equal(isPeriodicDisclosure("interim_report"), true);
  assert.equal(isPeriodicDisclosure("announcement"), false);
  assert.equal(disclosureReportPeriod("quarterly_report", "2026Q1"), "2026Q1");
  assert.equal(disclosureReportPeriod("quarterly_report", "603986"), null);
  assert.equal(disclosureReportPeriod("announcement", "2026Q1"), null);
  assert.equal(disclosureSourceLabel("cninfo"), "巨潮");
  assert.equal(disclosureParseStatusLabel("parsed"), "已解析");
  assert.equal(disclosureParseStatusLabel("pending"), "待同步");
});

test("按全部与仅看财报筛选公告", () => {
  const rows = [
    { id: 1, disclosure_type: "annual_report" },
    { id: 2, disclosure_type: "announcement" },
    { id: 3, disclosure_type: "interim_report" }
  ];
  assert.deepEqual(filterDisclosures(rows, "all").map((item) => item.id), [1, 2, 3]);
  assert.deepEqual(filterDisclosures(rows, "periodic").map((item) => item.id), [1, 3]);
});
