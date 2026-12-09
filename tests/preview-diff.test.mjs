import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPreviewChanges,
  dayLabel,
} from "../lib/trips/preview-diff.ts";

const days = [
  {
    id: "day-1",
    dayIndex: 1,
    date: "2026-12-12",
    title: "周六",
    items: [
      {
        id: "item-a",
        type: "景点",
        title: "博物馆",
        startTime: "10:00",
        durationMinutes: 90,
        notes: "旧备注",
        cost: 0,
      },
      {
        id: "item-b",
        type: "用餐",
        title: "午餐",
        startTime: "12:00",
        durationMinutes: 60,
      },
    ],
  },
  {
    id: "day-2",
    dayIndex: 2,
    date: "2026-12-13",
    title: "周日",
    items: [
      {
        id: "item-c",
        type: "景点",
        title: "园林",
        startTime: "09:00",
        durationMinutes: 120,
      },
    ],
  },
];

test("dayLabel 输出星期与日期，无日期退回第 N 天", () => {
  assert.equal(dayLabel("2026-12-12", 1), "周六 · 12月12日");
  assert.equal(dayLabel("", 3), "第 3 天");
});

test("update_item  startTime 变化显示旧 → 新并归入对应日期", () => {
  const groups = buildPreviewChanges(days, [
    { type: "update_item", itemId: "item-a", patch: { startTime: "11:30" } },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].dayId, "day-1");
  const change = groups[0].changes[0];
  assert.equal(change.kind, "changed");
  assert.equal(change.title, "博物馆");
  assert.equal(change.summary, "10:00 → 11:30");
  assert.equal(change.itemId, "item-a");
});

test("新增 / 移除 / 改动分别标记并按日期分组", () => {
  const groups = buildPreviewChanges(days, [
    {
      type: "add_item",
      item: {
        dayId: "day-2",
        type: "景点",
        title: "夜游",
        startTime: "19:00",
        durationMinutes: 60,
      },
    },
    { type: "remove_item", itemId: "item-b" },
    { type: "update_item", itemId: "item-c", patch: { durationMinutes: 150 } },
  ]);
  assert.deepEqual(groups.map((group) => group.dayId), ["day-1", "day-2"]);
  const day1 = groups[0].changes;
  assert.equal(day1[0].kind, "removed");
  assert.equal(day1[0].title, "午餐");
  const day2 = groups[1].changes;
  assert.equal(day2[0].kind, "added");
  assert.equal(day2[0].title, "夜游");
  assert.match(day2[0].summary, /19:00–20:00/);
  assert.equal(day2[1].kind, "changed");
  assert.equal(day2[1].summary, "120 分钟 → 150 分钟");
});

test("跨天移动归入目标日期并说明来源", () => {
  const groups = buildPreviewChanges(days, [
    { type: "move_item", itemId: "item-a", dayId: "day-2", position: 0 },
  ]);
  assert.equal(groups[0].dayId, "day-2");
  assert.match(groups[0].changes[0].summary, /周六.*→.*周日/);
});

test("预算变更归入行程整体并显示旧 → 新", () => {
  const groups = buildPreviewChanges(days, [
    { type: "update_budget", budgetTotal: 8000 },
  ], 6000);
  assert.equal(groups[0].dayId, null);
  assert.equal(groups[0].dayLabel, "行程整体");
  assert.equal(groups[0].changes[0].summary, "预算 6000 元 → 8000 元");
});

test("锁定 / 解锁产生改动条目", () => {
  const groups = buildPreviewChanges(days, [
    { type: "lock_item", itemId: "item-a" },
    { type: "unlock_item", itemId: "item-b" },
  ]);
  const kinds = groups[0].changes.map((change) => change.summary);
  assert.deepEqual(kinds, ["锁定（AI 不再改动）", "解锁（允许调整）"]);
});