import assert from "node:assert/strict";
import test from "node:test";
import { and, eq } from "drizzle-orm";
import {
  itineraryItems,
  tripOperations,
  tripVersions,
  trips,
} from "../../db/schema.ts";
import { applyTripOperations, restoreTripVersion } from "../../lib/trips/commit.ts";
import { loadTrip } from "../../lib/trips/serialize.ts";
import { cleanupTrip, ensureMigrated, seedTrip, testDb } from "./helpers.mjs";

const { sql, db } = testDb();

test.after(async () => {
  await sql.end();
});

const addItem = (dayId, title, extra = {}) => ({
  type: "add_item",
  item: {
    dayId,
    type: "景点",
    title,
    startTime: "14:00",
    durationMinutes: 60,
    notes: "",
    cost: null,
    sourceType: "user_added",
    ...extra,
  },
});

const versionsOf = (tripId) =>
  db.select().from(tripVersions).where(eq(tripVersions.tripId, tripId));
const operationsOf = (tripId) =>
  db.select().from(tripOperations).where(eq(tripOperations.tripId, tripId));
const itemsOf = (tripId) =>
  db.select().from(itineraryItems).where(eq(itineraryItems.tripId, tripId));
const revisionOf = async (tripId) =>
  (await db.select().from(trips).where(eq(trips.id, tripId)).limit(1))[0].revision;

test("创建行程 → 应用变更 → 恢复版本 全流程一致", async () => {
  await ensureMigrated(db);
  const { userId, tripId, days, items } = await seedTrip(db, { itemsPerDay: 2 });
  try {
    const initial = await loadTrip(tripId);
    await db.insert(tripVersions).values({
      id: crypto.randomUUID(),
      tripId,
      revision: 1,
      label: "创建行程",
      snapshotJson: JSON.stringify(initial),
      createdBy: userId,
    });

    const applied = await applyTripOperations(db, {
      tripId,
      userId,
      baseRevision: 1,
      idempotencyKey: `flow-${crypto.randomUUID()}`,
      operations: [
        addItem(days[0].id, "新增的博物馆"),
        { type: "update_item", itemId: items[0].id, patch: { title: "改名后的安排" } },
        { type: "update_budget", budgetTotal: 2500 },
      ],
    });
    assert.equal(applied.kind, "applied");
    assert.equal(await revisionOf(tripId), 2);
    assert.equal((await itemsOf(tripId)).length, items.length + 1);
    const loaded = await loadTrip(tripId);
    assert.equal(loaded.budgetTotal, 2500);
    assert.ok(loaded.days[0].items.some((item) => item.title === "改名后的安排"));
    assert.equal((await versionsOf(tripId)).length, 2);
    assert.equal((await operationsOf(tripId)).length, 1);

    const [initialVersion] = await versionsOf(tripId);
    const restored = await restoreTripVersion(db, {
      tripId,
      userId,
      baseRevision: 2,
      versionId: initialVersion.id,
    });
    assert.equal(restored.kind, "applied");
    assert.equal(await revisionOf(tripId), 3);
    const afterRestore = await loadTrip(tripId);
    assert.equal(afterRestore.budgetTotal, null);
    assert.deepEqual(
      afterRestore.days.flatMap((day) => day.items.map((item) => item.id)).sort(),
      items.map((item) => item.id).sort(),
    );
    assert.equal((await versionsOf(tripId)).length, 3);
    assert.equal((await operationsOf(tripId)).length, 2);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("写入中途失败时整体回滚，不留部分写入", async () => {
  await ensureMigrated(db);
  const a = await seedTrip(db, { itemsPerDay: 2 });
  const b = await seedTrip(db, { itemsPerDay: 1 });
  try {
    const before = await itemsOf(a.tripId);
    const collidingId = b.items[0].id;
    await assert.rejects(
      applyTripOperations(db, {
        tripId: a.tripId,
        userId: a.userId,
        baseRevision: 1,
        idempotencyKey: `fail-${crypto.randomUUID()}`,
        operations: [
          addItem(a.days[0].id, "正常新增"),
          // 与另一行程的既有项目主键冲突：第二条插入必然失败
          addItem(a.days[0].id, "冲突新增", { id: collidingId }),
        ],
      }),
    );
    assert.equal(await revisionOf(a.tripId), 1);
    const after = await itemsOf(a.tripId);
    assert.deepEqual(
      after.map((item) => item.id).sort(),
      before.map((item) => item.id).sort(),
    );
    assert.equal((await versionsOf(a.tripId)).length, 0);
    assert.equal((await operationsOf(a.tripId)).length, 0);
    // 另一行程不受影响
    assert.equal((await itemsOf(b.tripId)).length, b.items.length);
  } finally {
    await cleanupTrip(db, a.tripId, a.userId);
    await cleanupTrip(db, b.tripId, b.userId);
  }
});

test("同一版本的并发提交只有一个成功，另一个收到版本冲突", async () => {
  await ensureMigrated(db);
  const { userId, tripId, days } = await seedTrip(db, { itemsPerDay: 1 });
  try {
    const outcomes = await Promise.all([
      applyTripOperations(db, {
        tripId,
        userId,
        baseRevision: 1,
        idempotencyKey: `race-a-${crypto.randomUUID()}`,
        operations: [addItem(days[0].id, "并发安排A")],
      }),
      applyTripOperations(db, {
        tripId,
        userId,
        baseRevision: 1,
        idempotencyKey: `race-b-${crypto.randomUUID()}`,
        operations: [addItem(days[1].id, "并发安排B")],
      }),
    ]);
    const kinds = outcomes.map((outcome) => outcome.kind).sort();
    assert.deepEqual(kinds, ["applied", "conflict"]);
    const conflict = outcomes.find((outcome) => outcome.kind === "conflict");
    assert.equal(conflict.currentRevision, 2);
    assert.equal(await revisionOf(tripId), 2);
    const titles = (await itemsOf(tripId)).map((item) => item.title);
    assert.equal(
      titles.filter((title) => title === "并发安排A" || title === "并发安排B").length,
      1,
    );
    assert.equal((await versionsOf(tripId)).length, 1);
    assert.equal((await operationsOf(tripId)).length, 1);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("并发的应用与回滚互相串行，不会互相覆盖", async () => {
  await ensureMigrated(db);
  const { userId, tripId, days } = await seedTrip(db, { itemsPerDay: 1 });
  try {
    const initial = await loadTrip(tripId);
    const versionId = crypto.randomUUID();
    await db.insert(tripVersions).values({
      id: versionId,
      tripId,
      revision: 1,
      label: "创建行程",
      snapshotJson: JSON.stringify(initial),
      createdBy: userId,
    });
    const outcomes = await Promise.all([
      applyTripOperations(db, {
        tripId,
        userId,
        baseRevision: 1,
        idempotencyKey: `mix-a-${crypto.randomUUID()}`,
        operations: [addItem(days[0].id, "混合并发新增")],
      }),
      restoreTripVersion(db, { tripId, userId, baseRevision: 1, versionId }),
    ]);
    assert.deepEqual(outcomes.map((outcome) => outcome.kind).sort(), [
      "applied",
      "conflict",
    ]);
    assert.equal(await revisionOf(tripId), 2);
    assert.equal((await operationsOf(tripId)).length, 1);
    assert.equal((await versionsOf(tripId)).length, 2);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("相同幂等键重放只生效一次", async () => {
  await ensureMigrated(db);
  const { userId, tripId, days } = await seedTrip(db);
  try {
    const key = `replay-${crypto.randomUUID()}`;
    const first = await applyTripOperations(db, {
      tripId,
      userId,
      baseRevision: 1,
      idempotencyKey: key,
      operations: [addItem(days[0].id, "幂等安排")],
    });
    assert.equal(first.kind, "applied");
    const second = await applyTripOperations(db, {
      tripId,
      userId,
      baseRevision: 1,
      idempotencyKey: key,
      operations: [addItem(days[0].id, "幂等安排")],
    });
    assert.equal(second.kind, "replay");
    assert.equal(await revisionOf(tripId), 2);
    assert.equal((await itemsOf(tripId)).length, 1);
    assert.equal((await operationsOf(tripId)).length, 1);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("所有权与版本校验失败时不产生任何写入", async () => {
  await ensureMigrated(db);
  const { userId, tripId, days } = await seedTrip(db, { itemsPerDay: 1 });
  try {
    await assert.rejects(
      applyTripOperations(db, {
        tripId,
        userId: `${userId}_intruder`,
        baseRevision: 1,
        idempotencyKey: `owner-${crypto.randomUUID()}`,
        operations: [addItem(days[0].id, "越权安排")],
      }),
      /TRIP_NOT_FOUND/,
    );
    const stale = await applyTripOperations(db, {
      tripId,
      userId,
      baseRevision: 99,
      idempotencyKey: `stale-${crypto.randomUUID()}`,
      operations: [addItem(days[0].id, "过期版本安排")],
    });
    assert.equal(stale.kind, "conflict");
    assert.equal(stale.currentRevision, 1);
    assert.equal(await revisionOf(tripId), 1);
    assert.equal((await itemsOf(tripId)).length, 2);
    assert.equal((await versionsOf(tripId)).length, 0);
    assert.equal((await operationsOf(tripId)).length, 0);
    await assert.rejects(
      restoreTripVersion(db, {
        tripId,
        userId,
        baseRevision: 1,
        versionId: crypto.randomUUID(),
      }),
      /VERSION_NOT_FOUND/,
    );
    assert.equal(await revisionOf(tripId), 1);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("锁定项目在事务内仍受保护且整体回滚", async () => {
  await ensureMigrated(db);
  const { userId, tripId, days, items } = await seedTrip(db, { itemsPerDay: 1 });
  try {
    await db
      .update(itineraryItems)
      .set({ locked: true })
      .where(and(eq(itineraryItems.id, items[0].id), eq(itineraryItems.tripId, tripId)));
    await assert.rejects(
      applyTripOperations(db, {
        tripId,
        userId,
        baseRevision: 1,
        idempotencyKey: `locked-${crypto.randomUUID()}`,
        operations: [
          addItem(days[0].id, "先新增"),
          { type: "remove_item", itemId: items[0].id },
        ],
      }),
      /LOCKED_ITEM_PROTECTED/,
    );
    assert.equal(await revisionOf(tripId), 1);
    assert.equal((await itemsOf(tripId)).length, 2);
    assert.equal((await operationsOf(tripId)).length, 0);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});