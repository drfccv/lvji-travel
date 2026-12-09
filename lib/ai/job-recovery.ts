import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "@/db";
import { aiJobs, users } from "@/db/schema";
import { timestampMs } from "./job-public";
import { isJobLoopActive } from "./jobs";
import type { JobContext } from "./planner";

/**
 * AI 任务的服务端恢复。
 *
 * 进程重启后，数据库里可能残留「running」但实际已无人执行的任务，以及
 * 阶段之间等待推进的「queued」任务。recoverAiJobs 把超过 staleAfterMs
 * 没有心跳的 running 任务 CAS 回 queued，再为所有可推进且本进程没有
 * 活跃循环的任务重建执行循环，从最近检查点继续。
 */

export const DEFAULT_JOB_STALE_MS = 360000;

/**
 * 从 userId 重建内部请求身份头，不在任务上下文里存储任何凭证：
 * - anon_<32hex> 可反推匿名 ID；
 * - 认证用户的 email 存于 users 表。
 */
export async function identityHeadersForUser(
  db: Database,
  userId: string,
): Promise<Record<string, string> | null> {
  if (userId.startsWith("anon_")) {
    const anonymousId = userId.slice("anon_".length);
    return /^[0-9a-f]{32}$/.test(anonymousId)
      ? { "x-lvji-anonymous-id": anonymousId }
      : null;
  }
  const row = (
    await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
  )[0];
  return row?.email ? { "oai-authenticated-user-email": row.email } : null;
}

export type RecoverAiJobsOptions = {
  startLoop: (
    jobId: string,
    userId: string,
    auth: Record<string, string>,
    origin: string,
  ) => void;
  staleAfterMs?: number;
  now?: number;
  fallbackOrigin?: string;
};

export async function recoverAiJobs(
  db: Database,
  options: RecoverAiJobsOptions,
) {
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_JOB_STALE_MS;
  const now = options.now ?? Date.now();
  const fallbackOrigin =
    options.fallbackOrigin ||
    process.env.INTERNAL_ORIGIN ||
    "http://127.0.0.1:4173";
  const rows = await db
    .select()
    .from(aiJobs)
    .where(inArray(aiJobs.status, ["queued", "running"]));
  let requeued = 0;
  let resumed = 0;
  for (const job of rows) {
    if (job.status === "running") {
      if (now - timestampMs(job.updatedAt) < staleAfterMs) continue;
      const claimed = await db
        .update(aiJobs)
        .set({
          status: "queued",
          error: "检测到服务重启，正在从最近检查点恢复",
          updatedAt: new Date(now).toISOString(),
        })
        .where(and(eq(aiJobs.id, job.id), eq(aiJobs.status, "running")))
        .returning({ id: aiJobs.id });
      if (!claimed.length) continue;
      requeued += 1;
    }
    if (isJobLoopActive(job.id)) continue;
    const auth = await identityHeadersForUser(db, job.userId);
    if (!auth) continue;
    const context = JSON.parse(job.contextJson || "{}") as JobContext;
    options.startLoop(
      job.id,
      job.userId,
      auth,
      context.origin || fallbackOrigin,
    );
    resumed += 1;
  }
  return { requeued, resumed };
}