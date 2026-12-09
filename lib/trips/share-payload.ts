/**
 * 只读分享 payload：剥离所有者身份、总预算与个人约束，
 * 只保留同行人执行行程所需的时间轴、集合点、地址与导航信息。
 * 纯函数模块，服务端与 Pages Demo 共用。
 */

export type SharedItem = {
  id: string;
  type: string;
  title: string;
  startTime: string;
  durationMinutes: number;
  position: number;
  notes: string;
  cost: number | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  imageUrl: string | null;
};

export type SharedDay = {
  id: string;
  dayIndex: number;
  date: string;
  title: string;
  weather: {
    weather: string;
    low: number;
    high: number;
    advice: string;
  } | null;
  items: SharedItem[];
  routes: Array<{
    fromItemId: string;
    toItemId: string;
    mode: string;
    durationMinutes: number | null;
    distanceMeters: number | null;
  }>;
};

export type SharedTrip = {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency: string;
  updatedAt: string | null;
  days: SharedDay[];
};

type InputItem = {
  id: string;
  type: string;
  title: string;
  startTime: string;
  durationMinutes: number;
  position: number;
  notes?: string | null;
  cost?: number | null;
  metadata?: {
    address?: string;
    location?: string;
    imageUrl?: string;
  } | null;
  place?: {
    address?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  } | null;
};

type InputDay = {
  id: string;
  dayIndex: number;
  date: string;
  title: string;
  weather?: {
    weather?: string;
    low?: number;
    high?: number;
    advice?: string;
  } | null;
  items?: InputItem[];
  routes?: Array<{
    fromItemId: string;
    toItemId: string;
    mode: string;
    durationMinutes?: number | null;
    distanceMeters?: number | null;
  }>;
};

export type ShareTripInput = {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  currency?: string | null;
  updatedAt?: string | null;
  days?: InputDay[];
};

/** metadata.location 约定为 "经度,纬度" 字符串。 */
const coordinatePair = (value: unknown): [number, number] | null => {
  if (typeof value !== "string") return null;
  const match = value
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lng = Number(match[1]);
  const lat = Number(match[2]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return null;
  return [lng, lat];
};

export function publicSharePayload(trip: ShareTripInput): SharedTrip {
  return {
    title: trip.title,
    destination: trip.destination,
    startDate: trip.startDate,
    endDate: trip.endDate,
    currency: trip.currency || "CNY",
    updatedAt: trip.updatedAt || null,
    days: (trip.days || []).map((day) => ({
      id: day.id,
      dayIndex: day.dayIndex,
      date: day.date,
      title: day.title,
      weather: day.weather
        ? {
            weather: String(day.weather.weather ?? ""),
            low: Number(day.weather.low ?? 0),
            high: Number(day.weather.high ?? 0),
            advice: String(day.weather.advice ?? ""),
          }
        : null,
      items: (day.items || [])
        .slice()
        .sort((a, b) => a.position - b.position)
        .map((item) => {
          const pair = coordinatePair(item.metadata?.location);
          return {
            id: item.id,
            type: item.type,
            title: item.title,
            startTime: item.startTime,
            durationMinutes: item.durationMinutes,
            position: item.position,
            notes: item.notes || "",
            cost: item.cost ?? null,
            address: item.metadata?.address || item.place?.address || null,
            latitude: item.place?.latitude ?? pair?.[1] ?? null,
            longitude: item.place?.longitude ?? pair?.[0] ?? null,
            imageUrl: item.metadata?.imageUrl || null,
          };
        }),
      routes: (day.routes || []).map((route) => ({
        fromItemId: route.fromItemId,
        toItemId: route.toItemId,
        mode: route.mode,
        durationMinutes: route.durationMinutes ?? null,
        distanceMeters: route.distanceMeters ?? null,
      })),
    })),
  };
}

/** 集合点：notes 中包含「集合」的整行（一条备注保持完整，不按分号拆碎）。 */
export const meetingLines = (notes: string) =>
  (notes || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.includes("集合"));

/** 一键导航：有坐标用高德标记点，否则按地址/名称搜索。 */
export function navigationUrl(item: {
  title: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
}) {
  if (item.latitude != null && item.longitude != null)
    return `https://uri.amap.com/marker?position=${item.longitude},${item.latitude}&name=${encodeURIComponent(item.title)}&src=lvji-travel&coordinate=gaode&callnative=1`;
  return `https://uri.amap.com/search?keyword=${encodeURIComponent(item.address || item.title)}&src=lvji-travel&callnative=1`;
}

export const endTime = (startTime: string, durationMinutes: number) => {
  const [hours, minutes] = (startTime || "").split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return "";
  const total = hours * 60 + minutes + (durationMinutes || 0);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

export type NextItemStatus = "ongoing" | "upcoming";
export type NextItemInfo = { item: SharedItem; status: NextItemStatus } | null;

const localDateKey = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

const minutesOfDay = (time: string) => {
  const [hours, minutes] = (time || "").split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
};

/**
 * 同行人出门时最关心的「下一项安排」：
 * - 当天：返回第一个尚未结束的安排（正在进行或即将开始）；全部结束返回 null。
 * - 未来日期或日期待定：返回当天首项。
 * - 已过去的日期：返回 null。
 */
export function nextSharedItem(
  day: SharedDay | undefined,
  now: Date,
): NextItemInfo {
  const items = day?.items || [];
  if (!items.length) return null;
  const todayKey = localDateKey(now);
  if (day?.date && day.date < todayKey) return null;
  if (day?.date === todayKey) {
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    for (const item of items) {
      const start = minutesOfDay(item.startTime);
      const end = start + (item.durationMinutes || 0);
      if (end > nowMinutes)
        return { item, status: start <= nowMinutes ? "ongoing" : "upcoming" };
    }
    return null;
  }
  return { item: items[0], status: "upcoming" };
}