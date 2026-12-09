import assert from "node:assert/strict";
import test from "node:test";
import {
  endTime,
  meetingLines,
  navigationUrl,
  nextSharedItem,
  publicSharePayload,
} from "../lib/trips/share-payload.ts";

const sampleTrip = {
  id: "trip-1",
  userId: "anon_secret",
  title: "九江之旅",
  destination: "九江",
  startDate: "2026-12-10",
  endDate: "2026-12-11",
  currency: "CNY",
  budgetTotal: 5000,
  constraints: { travelers: 2, perPersonBudget: 2500 },
  constraintsJson: '{"travelers":2}',
  updatedAt: "2026-12-09T08:00:00.000Z",
  days: [
    {
      id: "day-1",
      dayIndex: 1,
      date: "2026-12-10",
      title: "抵达",
      weather: { weather: "晴", low: 8, high: 16, advice: "带外套", verifiedAt: "x" },
      items: [
        {
          id: "item-b",
          type: "景点",
          title: "琵琶亭",
          startTime: "10:00",
          durationMinutes: 60,
          position: 1,
          notes: "门票约20元",
          cost: 20,
          locked: true,
          sourceType: "mcp_verified",
          metadata: { address: "滨江东路908号", location: "116.02,29.73", introduction: "不该外泄的长文本" },
          place: null,
        },
        {
          id: "item-a",
          type: "交通",
          title: "酒店集合",
          startTime: "08:30",
          durationMinutes: 30,
          position: 0,
          notes: "集合点：酒店大堂；08:30 集合出发",
          cost: null,
          metadata: { location: "not-a-coordinate" },
          place: { address: "南湖路116号", latitude: 29.71, longitude: 115.99 },
        },
      ],
      routes: [
        {
          id: "route-1",
          fromItemId: "item-a",
          toItemId: "item-b",
          mode: "driving",
          durationMinutes: 15,
          distanceMeters: 6200,
          detailsJson: "{}",
        },
      ],
    },
  ],
};

test("publicSharePayload 剥离隐私字段并保留执行信息", () => {
  const payload = publicSharePayload(sampleTrip);
  assert.equal(payload.title, "九江之旅");
  for (const key of ["userId", "budgetTotal", "constraints", "constraintsJson", "id"])
    assert.equal(key in payload, false, `payload 不应包含 ${key}`);
  const day = payload.days[0];
  assert.deepEqual(Object.keys(day.weather).sort(), ["advice", "high", "low", "weather"]);
  assert.deepEqual(day.items.map((item) => item.id), ["item-a", "item-b"]);
  const first = day.items[0];
  assert.equal(first.notes, "集合点：酒店大堂；08:30 集合出发");
  assert.equal(first.address, "南湖路116号");
  assert.equal(first.latitude, 29.71);
  assert.equal(first.longitude, 115.99);
  const second = day.items[1];
  assert.equal(second.address, "滨江东路908号");
  assert.equal(second.latitude, 29.73);
  assert.equal(second.longitude, 116.02);
  assert.equal("introduction" in second, false);
  assert.equal("locked" in second, false);
  assert.deepEqual(day.routes, [
    {
      fromItemId: "item-a",
      toItemId: "item-b",
      mode: "driving",
      durationMinutes: 15,
      distanceMeters: 6200,
    },
  ]);
});

test("非法坐标不会进入导航 payload", () => {
  const payload = publicSharePayload({
    ...sampleTrip,
    days: [
      {
        ...sampleTrip.days[0],
        items: [
          {
            id: "x",
            type: "景点",
            title: "测试",
            startTime: "09:00",
            durationMinutes: 60,
            position: 0,
            metadata: { location: "999,999" },
          },
        ],
      },
    ],
  });
  assert.equal(payload.days[0].items[0].latitude, null);
  assert.equal(payload.days[0].items[0].longitude, null);
});

test("meetingLines 提取集合信息", () => {
  assert.deepEqual(meetingLines("集合点：酒店大堂；08:30 集合出发"), [
    "集合点：酒店大堂；08:30 集合出发",
  ]);
  assert.deepEqual(meetingLines("第一行无关\n集合点：北门\n门票已预约"), [
    "集合点：北门",
  ]);
  assert.deepEqual(meetingLines("门票已预约"), []);
  assert.deepEqual(meetingLines(""), []);
});

test("navigationUrl 有坐标用标记点，无坐标按地址搜索", () => {
  const marker = navigationUrl({
    title: "琵琶亭",
    address: "滨江东路908号",
    latitude: 29.73,
    longitude: 116.02,
  });
  assert.match(marker, /^https:\/\/uri\.amap\.com\/marker\?position=116\.02,29\.73/);
  assert.match(marker, /name=%E7%90%B5%E7%90%B6%E4%BA%AD/);
  const search = navigationUrl({
    title: "琵琶亭",
    address: null,
    latitude: null,
    longitude: null,
  });
  assert.match(search, /^https:\/\/uri\.amap\.com\/search\?keyword=/);
});

test("endTime 计算结束时间并处理跨天", () => {
  assert.equal(endTime("09:00", 90), "10:30");
  assert.equal(endTime("23:30", 60), "00:30");
  assert.equal(endTime("", 60), "");
});

const nextDay = (date, items) => ({
  id: "day-x",
  dayIndex: 1,
  date,
  title: "测试日",
  weather: null,
  items: items.map((item, position) => ({
    id: `item-${position}`,
    type: "景点",
    title: `安排${position}`,
    startTime: item[0],
    durationMinutes: item[1],
    position,
    notes: "",
    cost: null,
    address: null,
    latitude: null,
    longitude: null,
    imageUrl: null,
  })),
  routes: [],
});

test("nextSharedItem 当天返回正在进行或即将开始的安排", () => {
  const day = nextDay("2026-12-10", [
    ["08:30", 30],
    ["10:00", 60],
  ]);
  const ongoing = nextSharedItem(day, new Date("2026-12-10T08:45:00"));
  assert.equal(ongoing.status, "ongoing");
  assert.equal(ongoing.item.startTime, "08:30");
  const upcoming = nextSharedItem(day, new Date("2026-12-10T09:30:00"));
  assert.equal(upcoming.status, "upcoming");
  assert.equal(upcoming.item.startTime, "10:00");
  assert.equal(nextSharedItem(day, new Date("2026-12-10T11:30:00")), null);
});

test("nextSharedItem 未来日期取首项，过去日期与空日返回 null", () => {
  const future = nextDay("2026-12-11", [["09:00", 60]]);
  const info = nextSharedItem(future, new Date("2026-12-10T08:00:00"));
  assert.equal(info.status, "upcoming");
  assert.equal(info.item.startTime, "09:00");
  const past = nextDay("2026-12-09", [["09:00", 60]]);
  assert.equal(nextSharedItem(past, new Date("2026-12-10T08:00:00")), null);
  const undated = nextDay("", [["09:00", 60]]);
  assert.equal(nextSharedItem(undated, new Date("2026-12-10T08:00:00")).item.startTime, "09:00");
  assert.equal(nextSharedItem(nextDay("2026-12-10", []), new Date("2026-12-10T08:00:00")), null);
});