import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { aiJobs } from "../../db/schema.ts";
import { cleanupTrip, ensureMigrated, seedTrip, testDb } from "./helpers.mjs";

/**
 * 续跑验收：生成途中 kill 服务进程，再由「重启后的进程」恢复。
 * 只 stub 网络边界（planner-stub），状态机 / 检查点 / 恢复走真实代码。
 * 断言：任务最终 completed；已完成的快速查询只执行一次；被中断的慢速
 * 查询恰好重跑一次。
 */

const root = path.resolve(fileURLToPath(import.meta.url), "../../..");
const { sql, db } = testDb();

test.after(async () => {
  await sql.end();
});

const FAST_SIGNATURE = 'fast_query:{"q":"fast"}';
const SLOW_SIGNATURE = 'slow_query:{"q":"slow"}';

const waitFor = async (predicate, timeoutMs, intervalMs = 150) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor 超时");
};

const readJob = async (jobId) =>
  (await db.select().from(aiJobs).where(eq(aiJobs.id, jobId)).limit(1))[0];

test("生成途中重启服务：任务续跑完成且已完成查询只执行一次", async () => {
  await ensureMigrated(db);
  await sql`CREATE TABLE IF NOT EXISTS stub_mcp_calls (signature text PRIMARY KEY, calls integer NOT NULL DEFAULT 0)`;
  await sql`TRUNCATE stub_mcp_calls`;
  const { userId, tripId } = await seedTrip(db);
  const jobId = crypto.randomUUID();
  await db.insert(aiJobs).values({
    id: jobId,
    userId,
    tripId,
    prompt: "帮我查询实时信息",
    useMcp: true,
    status: "queued",
    stage: "discovering_mcp",
    contextJson: JSON.stringify({
      mode: "conversation",
      responseKind: "plan",
      conversation: [],
      origin: "http://127.0.0.1:4173",
    }),
  });
  const childEnv = { ...process.env, LVJI_TEST_PLANNER_STUB: "1" };
  const spawnChild = (script, args) =>
    spawn(
      process.execPath,
      ["--import", "./tests/helpers/register.mjs", script, ...args],
      { cwd: root, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
    );
  const a = spawnChild("tests/helpers/run-job-child.mjs", [jobId, userId]);
  let aOutput = "";
  a.stdout.on("data", (chunk) => (aOutput += chunk));
  a.stderr.on("data", (chunk) => (aOutput += chunk));
  const aExited = new Promise((resolve) => a.on("exit", resolve));
  try {
    await waitFor(async () => {
      const context = JSON.parse((await readJob(jobId))?.contextJson || "{}");
      return context.pendingToolResults?.[FAST_SIGNATURE] ? true : null;
    }, 20000);
    assert.equal(a.exitCode, null, `子进程 A 提前退出：${aOutput}`);
    a.kill();
    await aExited;
    const mid = await readJob(jobId);
    assert.equal(mid.status, "running");
    assert.equal(mid.stage, "calling_mcp");

    const b = spawnChild("tests/helpers/recover-job-child.mjs", [jobId]);
    let bOut = "";
    let bErr = "";
    b.stdout.on("data", (chunk) => (bOut += chunk));
    b.stderr.on("data", (chunk) => (bErr += chunk));
    const bCode = await new Promise((resolve) => b.on("exit", resolve));
    assert.equal(bCode, 0, `恢复子进程失败：${bOut}\n${bErr}`);
    const report = JSON.parse(bOut.trim().split("\n").pop());
    assert.equal(report.status, "completed");
    assert.equal(report.summary.requeued, 1);

    const final = await readJob(jobId);
    assert.equal(final.status, "completed");
    assert.equal(final.stage, "ready_for_review");
    assert.ok(JSON.parse(final.resultJson).message);
    assert.equal(JSON.parse(final.contextJson).pendingToolResults, undefined);

    const counts = await sql`SELECT signature, calls FROM stub_mcp_calls`;
    const bySignature = Object.fromEntries(
      counts.map((row) => [row.signature, Number(row.calls)]),
    );
    assert.equal(bySignature[FAST_SIGNATURE], 1, "已完成的快速查询被重复执行");
    assert.equal(bySignature[SLOW_SIGNATURE], 2, "被中断的慢速查询应恰好重跑一次");
  } finally {
    if (a.exitCode === null) {
      a.kill();
      await aExited;
    }
    await db.delete(aiJobs).where(eq(aiJobs.id, jobId));
    await cleanupTrip(db, tripId, userId);
  }
});