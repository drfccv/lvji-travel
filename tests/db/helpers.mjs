import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "../../db/schema.ts";
import { itineraryItems, tripDays, trips, users } from "../../db/schema.ts";

/**
 * Shared helpers for real-PostgreSQL integration tests.
 * Requires DATABASE_URL pointing at a disposable database; migrations are
 * applied automatically so the suite is self-contained.
 */
export function testDb() {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL is required for db integration tests");
  const sql = postgres(url, { max: 8, idle_timeout: 5, connect_timeout: 10 });
  const db = drizzle(sql, { schema });
  return { sql, db };
}

let migrated;
export async function ensureMigrated(db) {
  migrated ??= migrate(db, { migrationsFolder: "./drizzle" });
  await migrated;
}

export async function seedTrip(db, { dayCount = 2, itemsPerDay = 0 } = {}) {
  const userId = `test_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
  const tripId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@test.lvji.invalid`,
    displayName: "集成测试",
  });
  const days = Array.from({ length: dayCount }, (_, index) => ({
    id: crypto.randomUUID(),
    tripId,
    dayIndex: index + 1,
    date: `2026-12-${String(index + 10).padStart(2, "0")}`,
    title: `第 ${index + 1} 天`,
  }));
  await db.insert(trips).values({
    id: tripId,
    userId,
    title: "原子性测试行程",
    destination: "测试市",
    startDate: days[0].date,
    endDate: days[dayCount - 1].date,
  });
  await db.insert(tripDays).values(days);
  const items = [];
  for (const day of days)
    for (let index = 0; index < itemsPerDay; index++)
      items.push({
        id: crypto.randomUUID(),
        tripId,
        dayId: day.id,
        type: "景点",
        title: `${day.title}安排${index + 1}`,
        startTime: `${String(9 + index * 2).padStart(2, "0")}:00`,
        durationMinutes: 90,
        position: index,
        sourceType: "user_added",
      });
  if (items.length) await db.insert(itineraryItems).values(items);
  return { userId, tripId, days, items };
}

export async function cleanupTrip(db, tripId, userId) {
  await db.delete(trips).where(eq(trips.id, tripId));
  await db.delete(users).where(eq(users.id, userId));
}