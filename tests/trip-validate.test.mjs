import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConflictFixPrompt,
  validateTripSnapshot,
} from "../lib/trips/validate.ts";

const item = (id, title, startTime, durationMinutes, extra = {}) => ({
  id,
  title,
  type: "景点",
  startTime,
  durationMinutes,
  ...extra,
});

const day = (items, routes = []) => ({
  id: "day-1",
  dayIndex: 1,
  date: "2026-12-10",
  items,
  routes,
});

test("时间重叠会定位到当天两个具体安排", () => {
  const issues = validateTripSnapshot({
    days: [
      day([
        item("a", "博物馆", "09:00", 120),
        item("b", "午餐", "10:30", 60),
      ]),
    ],
  });
  const overlap = issues.find((issue) => issue.code === "TIME_OVERLAP");
  assert.ok(overlap);
  assert.equal(overlap.severity, "error");
  assert.equal(overlap.dayId, "day-1");
  assert.deepEqual(overlap.items.map((x) => x.id), ["a", "b"]);
  assert.match(overlap.message, /重叠 30 分钟/);
});

test("实测路线换乘不足报错误，并标注实测依据", () => {
  const issues = validateTripSnapshot({
    days: [
      day(
        [
          item("a", "外滩", "09:00", 90, { metadata: { poiId: "p1" } }),
          item("b", "豫园", "10:40", 90, { metadata: { poiId: "p2" } }),
        ],
        [
          {
            fromItemId: "a",
            toItemId: "b",
            mode: "transit",
            durationMinutes: 35,
            sourceType: "mcp_verified",
            verifiedAt: "2026-12-01T08:00:00Z",
          },
        ],
      ),
    ],
  });
  const transfer = issues.find((issue) => issue.code === "TRANSFER_INSUFFICIENT");
  assert.ok(transfer);
  assert.equal(transfer.severity, "error");
  assert.equal(transfer.basis.kind, "measured");
  assert.match(transfer.message, /至少需要 45 分钟/);
  assert.deepEqual(transfer.items.map((x) => x.id), ["a", "b"]);
});

test("估算路线换乘不足只提醒，并标注估算", () => {
  const issues = validateTripSnapshot({
    days: [
      day(
        [
          item("a", "A地", "09:00", 60, { metadata: { poiId: "p1" } }),
          item("b", "B地", "10:20", 60, { metadata: { poiId: "p2" } }),
        ],
        [
          {
            fromItemId: "a",
            toItemId: "b",
            mode: "driving",
            durationMinutes: 30,
            sourceType: "ai_generated",
          },
        ],
      ),
    ],
  });
  const transfer = issues.find((issue) => issue.code === "TRANSFER_INSUFFICIENT");
  assert.ok(transfer);
  assert.equal(transfer.severity, "warning");
  assert.equal(transfer.basis.kind, "estimated");
});

test("无路线数据且间隔过小时标注待核实", () => {
  const issues = validateTripSnapshot({
    days: [
      day([
        item("a", "A地", "09:00", 60, { metadata: { poiId: "p1" } }),
        item("b", "B地", "10:05", 60, { metadata: { poiId: "p2" } }),
      ]),
    ],
  });
  const unverified = issues.find((issue) => issue.code === "TRANSFER_UNVERIFIED");
  assert.ok(unverified);
  assert.equal(unverified.basis.kind, "unverified");
});

test("同一地点（相同 poiId）不产生换乘提示", () => {
  const issues = validateTripSnapshot({
    days: [
      day([
        item("a", "景区入口", "09:00", 60, { metadata: { poiId: "p1" } }),
        item("b", "景区内展馆", "10:00", 60, { metadata: { poiId: "p1" } }),
      ]),
    ],
  });
  assert.equal(issues.length, 0);
});

test("到达时已闭园报错误，游览超出闭园报提醒，依据区分核验状态", () => {
  const issues = validateTripSnapshot({
    days: [
      day([
        item("a", "晚到的景点", "17:30", 60, {
          metadata: {
            openingHours: {
              close: "17:00",
              lastEntry: "16:30",
              source: "mcp_verified",
              verifiedAt: "2026-12-01T08:00:00Z",
            },
          },
        }),
        item("b", "逛不完的景点", "15:30", 180, {
          metadata: {
            openingHours: { close: "17:00", source: "ai_generated" },
          },
        }),
      ]),
    ],
  });
  const closed = issues.find((issue) => issue.code === "ARRIVAL_AFTER_CLOSE");
  assert.ok(closed);
  assert.equal(closed.severity, "error");
  assert.equal(closed.basis.kind, "measured");
  assert.equal(closed.items[0].id, "a");
  const overstay = issues.find((issue) => issue.code === "VISIT_ENDS_AFTER_CLOSE");
  assert.ok(overstay);
  assert.equal(overstay.severity, "warning");
  assert.equal(overstay.basis.kind, "estimated");
});

test("无开放时间数据时不闭园检查，干净日程无提示", () => {
  const issues = validateTripSnapshot({
    days: [
      day([
        item("a", "公园", "09:00", 90, { metadata: { poiId: "p1" } }),
        item("b", "湖边散步", "11:00", 60, { metadata: { poiId: "p1" } }),
      ]),
    ],
  });
  assert.equal(issues.length, 0);
});

test("冲突修复提示词携带 itemId 并要求保留锁定与最小变更", () => {
  const issues = validateTripSnapshot({
    days: [
      day([
        item("item-a", "博物馆", "09:00", 120),
        item("item-b", "午餐", "10:30", 60),
      ]),
    ],
  });
  const prompt = buildConflictFixPrompt(issues);
  assert.match(prompt, /itemId=item-a/);
  assert.match(prompt, /itemId=item-b/);
  assert.match(prompt, /dayId=day-1/);
  assert.match(prompt, /locked=true/);
  assert.match(prompt, /最小变更集/);
  assert.equal(buildConflictFixPrompt([]), "");
});