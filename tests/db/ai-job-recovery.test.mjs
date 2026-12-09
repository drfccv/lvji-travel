import assert from "node:assert/strict";
import test from "node:test";
import { eq } from "drizzle-orm";
import { aiJobs, users } from "../../db/schema.ts";
import {
  identityHeadersForUser,
  recoverAiJobs,
} from "../../lib/ai/job-recovery.ts";
import {
  buildToolCache,
  callSignature,
  checkpointToolResult,
} from "../../lib/ai/job-checkpoint.ts";
import { cleanupTrip, ensureMigrated, seedTrip, testDb } from "./helpers.mjs";

const { sql, db } = testDb();

test.after(async () => {
  await sql.end();
});

const insertJob = async (tripId, userId, overrides = {}) => {
  const id = crypto.randomUUID();
  await db.insert(aiJobs).values({
    id,
    userId,
    tripId,
    prompt: "恢复测试",
    useMcp: true,
    status: "queued",
    stage: "calling_mcp",
    contextJson: JSON.stringify({
      mode: "conversation",
      origin: "http://example.test",
    }),
    ...overrides,
  });
  return id;
};

test("identityHeadersForUser 从 userId 重建身份头", async () => {
  await ensureMigrated(db);
  const anonId = crypto.randomUUID().replaceAll("-", "");
  const anonUserId = `anon_${anonId}`;
  await db.insert(users).values({
    id: anonUserId,
    email: `${anonId}@anonymous.lvji.invalid`,
    displayName: "匿名访客",
  });
  const { userId, tripId } = await seedTrip(db);
  try {
    assert.deepEqual(await identityHeadersForUser(db, anonUserId), {
      "x-lvji-anonymous-id": anonId,
    });
    const email = (
      await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
    )[0].email;
    assert.deepEqual(await identityHeadersForUser(db, userId), {
      "oai-authenticated-user-email": email,
    });
    assert.equal(await identityHeadersForUser(db, "usr_missing"), null);
    assert.equal(await identityHeadersForUser(db, "anon_zzz"), null);
  } finally {
    await cleanupTrip(db, tripId, userId);
    await db.delete(users).where(eq(users.id, anonUserId));
  }
});

test("recoverAiJobs 只恢复中断与待推进任务", async () => {
  await ensureMigrated(db);
  const { userId, tripId } = await seedTrip(db);
  const now = Date.now();
  try {
    const stale = await insertJob(tripId, userId, {
      status: "running",
      updatedAt: new Date(now - 600000).toISOString(),
    });
    const fresh = await insertJob(tripId, userId, {
      status: "running",
      updatedAt: new Date(now).toISOString(),
    });
    const queued = await insertJob(tripId, userId, { status: "queued" });
    const done = await insertJob(tripId, userId, {
      status: "completed",
      stage: "ready_for_review",
    });
    const started = [];
    const summary = await recoverAiJobs(db, {
      staleAfterMs: 360000,
      now,
      startLoop: (jobId, uid, auth, origin) =>
        started.push({ jobId, uid, auth, origin }),
    });
    assert.deepEqual(summary, { requeued: 1, resumed: 2 });
    assert.deepEqual(
      started.map((entry) => entry.jobId).sort(),
      [stale, queued].sort(),
    );
    for (const entry of started) {
      assert.equal(entry.uid, userId);
      assert.ok(entry.auth["oai-authenticated-user-email"]);
      assert.equal(entry.origin, "http://example.test");
    }
    const rows = Object.fromEntries(
      (
        await db.select().from(aiJobs).where(eq(aiJobs.tripId, tripId))
      ).map((row) => [row.id, row]),
    );
    assert.equal(rows[stale].status, "queued");
    assert.match(rows[stale].error, /恢复/);
    assert.equal(rows[fresh].status, "running");
    assert.equal(rows[queued].status, "queued");
    assert.equal(rows[done].status, "completed");
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("checkpointToolResult 并发落盘互不覆盖", async () => {
  await ensureMigrated(db);
  const { userId, tripId } = await seedTrip(db);
  try {
    const jobId = await insertJob(tripId, userId, { status: "running" });
    const entries = ["a", "b", "c"].map((key) => [
      `tool_${key}:{"q":"${key}"}`,
      { content: `result-${key}`, trace: null },
    ]);
    await Promise.all(
      entries.map(([signature, result]) =>
        checkpointToolResult(db, jobId, signature, result),
      ),
    );
    const row = (
      await db
        .select({ contextJson: aiJobs.contextJson })
        .from(aiJobs)
        .where(eq(aiJobs.id, jobId))
        .limit(1)
    )[0];
    const pending = JSON.parse(row.contextJson).pendingToolResults;
    for (const [signature, result] of entries)
      assert.deepEqual(pending[signature], result);
    await db
      .update(aiJobs)
      .set({ status: "completed" })
      .where(eq(aiJobs.id, jobId));
    await checkpointToolResult(db, jobId, "late:{}", { content: "late" });
    const after = JSON.parse(
      (
        await db
          .select({ contextJson: aiJobs.contextJson })
          .from(aiJobs)
          .where(eq(aiJobs.id, jobId))
          .limit(1)
      )[0].contextJson,
    );
    assert.equal(after.pendingToolResults["late:{}"], undefined);
  } finally {
    await cleanupTrip(db, tripId, userId);
  }
});

test("buildToolCache 合并历史消息与检查点", () => {
  const call = {
    id: "c1",
    type: "function",
    function: { name: "t", arguments: '{"a":1}' },
  };
  const signature = callSignature(call);
  const context = {
    history: [
      { role: "assistant", content: null, tool_calls: [call] },
      { role: "tool", content: "from-history", tool_call_id: "c1" },
    ],
    pendingToolResults: {
      [signature]: { content: "from-checkpoint" },
      't:{"a":2}': { content: "checkpoint-only" },
    },
  };
  const cache = buildToolCache(context);
  assert.equal(cache.get(signature), "from-history");
  assert.equal(cache.get('t:{"a":2}'), "checkpoint-only");
});