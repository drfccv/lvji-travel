"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { demoApi } from "@/lib/demo-api";
import {
  endTime,
  meetingLines,
  navigationUrl,
  nextSharedItem,
  type SharedTrip,
} from "@/lib/trips/share-payload";
import "../share.css";

const fmt = (date: string) =>
  date
    ? new Intl.DateTimeFormat("zh-CN", {
        month: "short",
        day: "numeric",
        weekday: "short",
      }).format(new Date(`${date}T00:00:00`))
    : "日期待定";

const modeLabel: Record<string, string> = {
  walking: "步行",
  transit: "公交",
  driving: "驾车",
  riding: "骑行",
};

function ShareView() {
  const token = useSearchParams().get("token") || "";
  const [trip, setTrip] = useState<SharedTrip | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selectedDay, setSelectedDay] = useState(0);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    if (!token) {
      setError("分享链接不完整");
      setLoading(false);
      return;
    }
    try {
      const result =
        process.env.NEXT_PUBLIC_DEMO_MODE === "true"
          ? await demoApi<{ trip: SharedTrip }>(`/api/share/${token}`)
          : await fetch(`/api/share/${token}`, { cache: "no-store" }).then(
              async (response) => {
                const data = await response.json().catch(() => ({}));
                if (!response.ok)
                  throw new Error(
                    data.error === "SHARE_LINK_INVALID"
                      ? "分享链接已失效或被撤销"
                      : "加载失败，请稍后重试",
                  );
                return data as { trip: SharedTrip };
              },
            );
      setTrip(result.trip);
      const today = new Date();
      const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      const todayIndex = result.trip.days.findIndex(
        (day) => day.date === todayKey,
      );
      if (todayIndex >= 0) setSelectedDay(todayIndex);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "加载失败";
      setError(
        message === "SHARE_LINK_INVALID"
          ? "分享链接已失效或被撤销"
          : message,
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => void load());
    return () => window.cancelAnimationFrame(frame);
  }, [load]);

  if (loading)
    return (
      <main className="share-page">
        <p className="share-status">正在加载分享行程…</p>
      </main>
    );
  if (error || !trip)
    return (
      <main className="share-page">
        <section className="share-invalid">
          <h1>链接已失效</h1>
          <p>{error || "分享链接已失效或被撤销"}</p>
          <small>请联系行程创建者重新生成分享链接。</small>
        </section>
      </main>
    );

  const day = trip.days[selectedDay];
  const meetings = (day?.items || []).flatMap((item) =>
    meetingLines(item.notes).map((line) => ({
      id: `${item.id}-${line}`,
      time: item.startTime,
      title: item.title,
      line,
    })),
  );
  const nextInfo = nextSharedItem(day, now);
  const nextItem = nextInfo?.item ?? null;
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const isToday = day?.date === todayKey;
  const dayFinished = isToday && !nextItem && (day?.items.length || 0) > 0;

  return (
    <main className="share-page">
      <header className="share-hero">
        <span className="share-brand">旅迹 · 只读分享</span>
        <h1>{trip.title}</h1>
        <p>
          {trip.destination} · {trip.startDate || "日期待定"} 至{" "}
          {trip.endDate || "日期待定"}
        </p>
      </header>
      {nextItem && nextInfo && (
        <section className="share-next" aria-label="下一项安排">
          <span className="share-next-kicker">
            {nextInfo.status === "ongoing" ? "正在进行" : "下一项安排"}
            {isToday ? ` · 现在 ${clock}` : ""}
          </span>
          <div className="share-next-main">
            <div className="share-next-time">
              <b>{nextItem.startTime}</b>
              <span>– {endTime(nextItem.startTime, nextItem.durationMinutes)}</span>
            </div>
            <div className="share-next-body">
              <h2>{nextItem.title}</h2>
              {nextItem.address && (
                <p className="share-next-address">{nextItem.address}</p>
              )}
              {meetingLines(nextItem.notes).map((line) => (
                <p key={line} className="share-next-meeting">
                  {line}
                </p>
              ))}
            </div>
          </div>
          <a
            className="share-next-nav"
            href={navigationUrl(nextItem)}
            target="_blank"
            rel="noreferrer"
          >
            一键导航去这里
          </a>
        </section>
      )}
      {dayFinished && (
        <p className="share-done">今天的安排已全部结束，好好休息。</p>
      )}
      <nav className="share-days" aria-label="选择日期">
        {trip.days.map((entry, index) => (
          <button
            key={entry.id}
            className={index === selectedDay ? "active" : ""}
            onClick={() => setSelectedDay(index)}
          >
            <span>DAY {String(entry.dayIndex).padStart(2, "0")}</span>
            <b>{fmt(entry.date)}</b>
          </button>
        ))}
      </nav>
      {day?.weather && (
        <p className="share-weather">
          {day.weather.weather} {day.weather.low}°–{day.weather.high}° ·{" "}
          {day.weather.advice}
        </p>
      )}
      {meetings.length > 0 && (
        <section className="share-meeting" aria-label="集合点">
          <h2>集合点</h2>
          <ul>
            {meetings.map((meeting) => (
              <li key={meeting.id}>
                <b>
                  {meeting.time} · {meeting.title}
                </b>
                <span>{meeting.line}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="share-timeline" aria-label="当天时间轴">
        {(day?.items || []).map((item, index) => {
          const previous = day?.items[index - 1];
          const route = previous
            ? day?.routes.find(
                (entry) =>
                  entry.fromItemId === previous.id &&
                  entry.toItemId === item.id,
              )
            : null;
          return (
            <div key={item.id}>
              {route && (
                <p className="share-route">
                  {modeLabel[route.mode] || route.mode}
                  {route.durationMinutes != null
                    ? ` 约 ${route.durationMinutes} 分钟`
                    : ""}
                  {route.distanceMeters != null
                    ? ` · ${route.distanceMeters >= 1000 ? `${(route.distanceMeters / 1000).toFixed(1)} 公里` : `${route.distanceMeters} 米`}`
                    : ""}
                </p>
              )}
              <article
                className={`share-item${nextItem && item.id === nextItem.id ? " is-next" : ""}`}
              >
                <div className="share-time">
                  <b>{item.startTime}</b>
                  <span>{endTime(item.startTime, item.durationMinutes)}</span>
                </div>
                <div className="share-body">
                  <span className="share-type">{item.type}</span>
                  <h2>{item.title}</h2>
                  {item.address && (
                    <p className="share-address">{item.address}</p>
                  )}
                  {item.notes && <p className="share-notes">{item.notes}</p>}
                  {item.cost != null && item.cost > 0 && (
                    <small className="share-cost">
                      约 {item.cost} {trip.currency === "CNY" ? "元" : trip.currency}
                    </small>
                  )}
                  <a
                    className="share-nav"
                    href={navigationUrl(item)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    一键导航
                  </a>
                </div>
              </article>
            </div>
          );
        })}
        {(day?.items || []).length === 0 && (
          <p className="share-status">这一天还没有安排。</p>
        )}
      </section>
      <footer className="share-footer">
        由旅迹生成 · 只读视图，内容以创建者最新保存为准
      </footer>
    </main>
  );
}

export default function SharePage() {
  return (
    <Suspense
      fallback={
        <main className="share-page">
          <p className="share-status">正在加载分享行程…</p>
        </main>
      }
    >
      <ShareView />
    </Suspense>
  );
}