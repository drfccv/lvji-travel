/**
 * 行程预览自动检查：在用户确认变更之前，指出时间重叠、换乘不足、
 * 到达时景点已关闭等问题。每条提示定位到当天具体安排，并区分
 * 路线实测数据、估算与待核实信息。纯函数，不访问数据库。
 */

export type OpeningHours = {
  open?: string;
  close?: string;
  lastEntry?: string;
  source?: "mcp_verified" | "ai_generated" | "unverified";
  verifiedAt?: string;
};

export type IssueBasis = {
  kind: "measured" | "estimated" | "unverified";
  label: string;
  source?: string;
};

export type PreviewIssue = {
  code:
    | "TIME_OVERLAP"
    | "TRANSFER_INSUFFICIENT"
    | "TRANSFER_UNVERIFIED"
    | "ARRIVAL_AFTER_CLOSE"
    | "ARRIVAL_BEFORE_OPEN"
    | "VISIT_ENDS_AFTER_CLOSE";
  severity: "error" | "warning";
  dayId: string;
  dayIndex: number;
  date: string;
  items: Array<{ id: string; title: string; startTime: string }>;
  message: string;
  basis?: IssueBasis;
  suggestion: string;
};

type ValidatableItem = {
  id: string;
  title: string;
  type?: string;
  startTime: string;
  durationMinutes: number;
  locked?: boolean;
  placeId?: string | null;
  metadata?: {
    poiId?: string;
    location?: string;
    address?: string;
    openingHours?: OpeningHours | null;
  } | null;
};

type ValidatableRoute = {
  fromItemId: string;
  toItemId: string;
  mode?: string;
  durationMinutes?: number | null;
  sourceType?: string;
  verifiedAt?: string | null;
};

type ValidatableDay = {
  id: string;
  dayIndex?: number;
  date?: string;
  items: ValidatableItem[];
  routes?: ValidatableRoute[];
};

/** 工具耗时之外预留的步行进出、候车、停车缓冲。 */
export const TRANSFER_BUFFER_MINUTES = 10;
/** 未核验通勤时，低于该间隔即提醒。 */
export const UNVERIFIED_GAP_WARN_MINUTES = 15;

const toMinutes = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
};

const itemRef = (item: ValidatableItem) => ({
  id: item.id,
  title: item.title,
  startTime: item.startTime,
});

const locationKey = (item: ValidatableItem) =>
  item.placeId ||
  item.metadata?.poiId ||
  item.metadata?.location ||
  item.metadata?.address ||
  `title:${item.title.trim().toLowerCase()}`;

const modeLabel = (mode?: string) =>
  mode === "walking"
    ? "步行"
    : mode === "transit"
      ? "公交"
      : mode === "driving"
        ? "驾车"
        : mode === "cycling"
          ? "骑行"
          : "通勤";

const routeBasis = (route: ValidatableRoute): IssueBasis =>
  route.sourceType === "mcp_verified" && route.verifiedAt
    ? {
        kind: "measured",
        label: `路线实测（${route.verifiedAt.slice(0, 10)} 核验）`,
        source: route.sourceType,
      }
    : { kind: "estimated", label: "路线估算，未经实时核验", source: route.sourceType };

const hoursBasis = (hours: OpeningHours): IssueBasis =>
  hours.source === "mcp_verified" && hours.verifiedAt
    ? {
        kind: "measured",
        label: `开放时间实测（${hours.verifiedAt.slice(0, 10)} 核验）`,
        source: hours.source,
      }
    : hours.source === "ai_generated"
      ? { kind: "estimated", label: "开放时间为估算，建议复核", source: hours.source }
      : { kind: "unverified", label: "开放时间待核实", source: hours.source };

export function validateTripSnapshot(trip: {
  days: ValidatableDay[];
}): PreviewIssue[] {
  const issues: PreviewIssue[] = [];
  for (const day of trip.days || []) {
    const dayInfo = {
      dayId: day.id,
      dayIndex: day.dayIndex ?? 0,
      date: day.date || "",
    };
    const ordered = [...(day.items || [])].sort(
      (a, b) => toMinutes(a.startTime) - toMinutes(b.startTime),
    );
    for (let index = 0; index < ordered.length; index++) {
      const item = ordered[index];
      const start = toMinutes(item.startTime);
      const end = start + Number(item.durationMinutes || 0);

      const hours = item.metadata?.openingHours;
      if (hours && item.type !== "交通") {
        const basis = hoursBasis(hours);
        if (hours.lastEntry && start > toMinutes(hours.lastEntry)) {
          issues.push({
            code: "ARRIVAL_AFTER_CLOSE",
            severity: "error",
            ...dayInfo,
            items: [itemRef(item)],
            message: `「${item.title}」${item.startTime} 到达时已过最晚入场时间 ${hours.lastEntry}。`,
            basis,
            suggestion: `提前出发，或把「${item.title}」移到最晚入场时间之前。`,
          });
        } else if (hours.close && start >= toMinutes(hours.close)) {
          issues.push({
            code: "ARRIVAL_AFTER_CLOSE",
            severity: "error",
            ...dayInfo,
            items: [itemRef(item)],
            message: `「${item.title}」${item.startTime} 到达时已闭园（${hours.close} 关闭）。`,
            basis,
            suggestion: `把「${item.title}」提前到 ${hours.close} 之前，或改期。`,
          });
        } else {
          if (hours.open && start < toMinutes(hours.open))
            issues.push({
              code: "ARRIVAL_BEFORE_OPEN",
              severity: "warning",
              ...dayInfo,
              items: [itemRef(item)],
              message: `「${item.title}」${item.startTime} 到达早于开门时间 ${hours.open}，需要等待。`,
              basis,
              suggestion: `推迟开始时间到 ${hours.open} 之后。`,
            });
          if (hours.close && end > toMinutes(hours.close))
            issues.push({
              code: "VISIT_ENDS_AFTER_CLOSE",
              severity: "warning",
              ...dayInfo,
              items: [itemRef(item)],
              message: `「${item.title}」游览到 ${Math.floor(end / 60)}:${String(end % 60).padStart(2, "0")}，晚于闭园时间 ${hours.close}。`,
              basis,
              suggestion: `压缩游览时长或提前开始，确保闭园前结束。`,
            });
        }
      }

      const next = ordered[index + 1];
      if (!next) continue;
      const nextStart = toMinutes(next.startTime);
      if (end > nextStart) {
        issues.push({
          code: "TIME_OVERLAP",
          severity: "error",
          ...dayInfo,
          items: [itemRef(item), itemRef(next)],
          message: `「${item.title}」（${item.startTime} 起 ${item.durationMinutes} 分钟）与「${next.title}」（${next.startTime} 开始）时间重叠 ${end - nextStart} 分钟。`,
          suggestion: `推迟「${next.title}」或压缩「${item.title}」时长。`,
        });
        continue;
      }
      if (locationKey(item) === locationKey(next)) continue;
      const gap = nextStart - end;
      const routes = day.routes || [];
      const route =
        routes.find(
          (candidate) =>
            candidate.fromItemId === item.id && candidate.toItemId === next.id,
        ) ||
        routes.find(
          (candidate) =>
            candidate.fromItemId === next.id && candidate.toItemId === item.id,
        );
      if (route && route.durationMinutes != null) {
        const required = route.durationMinutes + TRANSFER_BUFFER_MINUTES;
        if (gap < required) {
          const basis = routeBasis(route);
          issues.push({
            code: "TRANSFER_INSUFFICIENT",
            severity: basis.kind === "measured" ? "error" : "warning",
            ...dayInfo,
            items: [itemRef(item), itemRef(next)],
            message: `「${item.title}」到「${next.title}」仅留 ${gap} 分钟；${modeLabel(route.mode)}${basis.kind === "measured" ? "实测" : "估算"}耗时 ${route.durationMinutes} 分钟，加 ${TRANSFER_BUFFER_MINUTES} 分钟缓冲至少需要 ${required} 分钟。`,
            basis,
            suggestion: `把「${next.title}」开始时间推迟至少 ${required - gap} 分钟，或插入独立交通项目。`,
          });
        }
      } else if (gap < UNVERIFIED_GAP_WARN_MINUTES) {
        issues.push({
          code: "TRANSFER_UNVERIFIED",
          severity: "warning",
          ...dayInfo,
          items: [itemRef(item), itemRef(next)],
          message: `「${item.title}」到「${next.title}」间隔仅 ${gap} 分钟，且通勤时间未经路线核验。`,
          basis: { kind: "unverified", label: "通勤待核实" },
          suggestion: `用路线工具核验两地通勤，或预留至少 ${UNVERIFIED_GAP_WARN_MINUTES} 分钟以上间隔。`,
        });
      }
    }
  }
  return issues;
}

/** 冲突修复提示词：只调整受影响时段，保留锁定安排。 */
export function buildConflictFixPrompt(issues: PreviewIssue[]): string {
  if (!issues.length) return "";
  const lines = issues.map((issue, index) => {
    const refs = issue.items
      .map((item) => `「${item.title}」(itemId=${item.id}, ${item.startTime})`)
      .join("、");
    const basis = issue.basis ? `依据：${issue.basis.label}。` : "";
    return `${index + 1}. [${issue.severity === "error" ? "必须修复" : "建议关注"}] ${issue.date || `第 ${issue.dayIndex} 天`}（dayId=${issue.dayId}）：${issue.message} 涉及项目：${refs}。${basis}建议：${issue.suggestion}`;
  });
  return `请修复当前行程变更预览中自动检查发现的以下冲突。要求：只调整受影响的时段和项目，优先用 update_item / move_item 修改下列未锁定项目，输出最小变更集；严禁修改 locked=true 的锁定安排，与锁定项目冲突时改为调整相邻的未锁定项目；不要改动清单之外的日期和时段，不要重新规划整个行程。修复后逐项说明调整内容。\n冲突清单：\n${lines.join("\n")}`;
}