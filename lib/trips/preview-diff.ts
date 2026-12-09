/**
 * AI 变更预览的逐日对照：把结构化 operations 翻译成
 * 「周六 · 博物馆 10:00 → 11:30」这类可读条目，并标记
 * 新增 / 改动 / 移除。纯函数，不访问数据库，客户端与测试共用。
 */

import type { TripOperation } from "./operations";

export type DiffItem = {
  id: string;
  type?: string;
  title: string;
  startTime: string;
  durationMinutes: number;
  notes?: string;
  cost?: number | null;
  locked?: boolean;
};

export type DiffDay = {
  id: string;
  dayIndex?: number;
  date?: string;
  title?: string;
  items: DiffItem[];
};

export type ChangeKind = "added" | "changed" | "removed";

export type PreviewChange = {
  key: string;
  kind: ChangeKind;
  dayId: string | null;
  dayLabel: string;
  itemId: string | null;
  title: string;
  summary: string;
};

export type PreviewChangeGroup = {
  dayId: string | null;
  dayLabel: string;
  changes: PreviewChange[];
};

const weekdayFormatter = new Intl.DateTimeFormat("zh-CN", { weekday: "short" });
const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "long",
  day: "numeric",
});

/** 「周六 · 12月12日」；无日期时退回「第 N 天」。 */
export function dayLabel(date?: string, dayIndex?: number): string {
  if (date) {
    const parsed = new Date(`${date}T00:00:00`);
    if (Number.isFinite(parsed.getTime()))
      return `${weekdayFormatter.format(parsed)} · ${dateFormatter.format(parsed)}`;
  }
  return `第 ${dayIndex ?? "?"} 天`;
}

const toMinutes = (time: string) => {
  const [hours, minutes] = (time || "").split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
};

const endTime = (startTime: string, durationMinutes: number) => {
  const total = toMinutes(startTime) + (durationMinutes || 0);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

const timeRange = (item: { startTime: string; durationMinutes: number }) =>
  `${item.startTime}–${endTime(item.startTime, item.durationMinutes)}`;

const amount = (value: number | null | undefined) =>
  value == null ? "未设置" : `${value} 元`;

/** 把一次 update_item 的 patch 翻译成「旧 → 新」摘要。 */
function updateSummary(current: DiffItem, patch: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof patch.startTime === "string" && patch.startTime !== current.startTime)
    parts.push(`${current.startTime} → ${patch.startTime}`);
  if (
    typeof patch.durationMinutes === "number" &&
    patch.durationMinutes !== current.durationMinutes
  )
    parts.push(`${current.durationMinutes} 分钟 → ${patch.durationMinutes} 分钟`);
  if (typeof patch.title === "string" && patch.title !== current.title)
    parts.push(`「${current.title}」→「${patch.title}」`);
  if (typeof patch.type === "string" && patch.type !== current.type)
    parts.push(`类型 ${current.type ?? "未设置"} → ${patch.type}`);
  if ("cost" in patch && patch.cost !== current.cost)
    parts.push(`费用 ${amount(current.cost)} → ${amount(patch.cost as number | null)}`);
  if (typeof patch.notes === "string" && patch.notes !== (current.notes ?? ""))
    parts.push("备注更新");
  if (patch.metadata) parts.push("地点信息更新");
  return parts.length ? parts.join(" · ") : "内容更新";
}

/**
 * 生成按天分组的变更对照。days 为当前行程快照，operations 为待确认变更。
 * 返回顺序与行程日期一致；预算等无日期变更归入「行程整体」。
 */
export function buildPreviewChanges(
  days: DiffDay[],
  operations: unknown[],
  currentBudgetTotal?: number | null,
): PreviewChangeGroup[] {
  const dayMap = new Map(days.map((day) => [day.id, day]));
  const findItem = (itemId: string): { day: DiffDay; item: DiffItem } | null => {
    for (const day of days) {
      const item = day.items.find((candidate) => candidate.id === itemId);
      if (item) return { day, item };
    }
    return null;
  };

  const changes: PreviewChange[] = [];
  (operations as TripOperation[]).forEach((operation, index) => {
    const key = `change-${index}`;
    if (operation.type === "add_item") {
      const day = dayMap.get(operation.item.dayId);
      changes.push({
        key,
        kind: "added",
        dayId: operation.item.dayId,
        dayLabel: dayLabel(day?.date, day?.dayIndex),
        itemId: operation.item.id ?? null,
        title: operation.item.title,
        summary: `${operation.item.type} · ${timeRange(operation.item)}`,
      });
    } else if (operation.type === "remove_item") {
      const hit = findItem(operation.itemId);
      changes.push({
        key,
        kind: "removed",
        dayId: hit?.day.id ?? null,
        dayLabel: dayLabel(hit?.day.date, hit?.day.dayIndex),
        itemId: operation.itemId,
        title: hit?.item.title ?? "已删除的安排",
        summary: hit ? `原 ${timeRange(hit.item)}` : "从行程中移除",
      });
    } else if (operation.type === "update_item") {
      const hit = findItem(operation.itemId);
      const patch = operation.patch as Record<string, unknown>;
      changes.push({
        key,
        kind: "changed",
        dayId: hit?.day.id ?? null,
        dayLabel: dayLabel(hit?.day.date, hit?.day.dayIndex),
        itemId: operation.itemId,
        title: (patch.title as string) || hit?.item.title || "安排",
        summary: hit ? updateSummary(hit.item, patch) : "内容更新",
      });
    } else if (operation.type === "move_item") {
      const hit = findItem(operation.itemId);
      const target = dayMap.get(operation.dayId);
      const crossDay = hit && hit.day.id !== operation.dayId;
      changes.push({
        key,
        kind: "changed",
        dayId: operation.dayId,
        dayLabel: dayLabel(target?.date, target?.dayIndex),
        itemId: operation.itemId,
        title: hit?.item.title ?? "安排",
        summary: crossDay
          ? `${dayLabel(hit?.day.date, hit?.day.dayIndex)} → ${dayLabel(target?.date, target?.dayIndex)}`
          : `调整到当天第 ${operation.position + 1} 位`,
      });
    } else if (operation.type === "lock_item" || operation.type === "unlock_item") {
      const hit = findItem(operation.itemId);
      changes.push({
        key,
        kind: "changed",
        dayId: hit?.day.id ?? null,
        dayLabel: dayLabel(hit?.day.date, hit?.day.dayIndex),
        itemId: operation.itemId,
        title: hit?.item.title ?? "安排",
        summary: operation.type === "lock_item" ? "锁定（AI 不再改动）" : "解锁（允许调整）",
      });
    } else if (operation.type === "update_budget") {
      changes.push({
        key,
        kind: "changed",
        dayId: null,
        dayLabel: "行程整体",
        itemId: null,
        title: "总预算",
        summary: `预算 ${amount(currentBudgetTotal)} → ${amount(operation.budgetTotal)}`,
      });
    }
  });

  const groups: PreviewChangeGroup[] = [];
  for (const day of days) {
    const dayChanges = changes.filter((change) => change.dayId === day.id);
    if (dayChanges.length)
      groups.push({
        dayId: day.id,
        dayLabel: dayLabel(day.date, day.dayIndex),
        changes: dayChanges,
      });
  }
  const rest = changes.filter(
    (change) => change.dayId == null || !dayMap.has(change.dayId),
  );
  if (rest.length)
    groups.push({ dayId: null, dayLabel: "行程整体", changes: rest });
  return groups;
}