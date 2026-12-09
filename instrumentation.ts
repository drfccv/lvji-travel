/**
 * Next.js 服务端启动钩子：恢复中断的 AI 任务。
 *
 * 进程重启后立即扫描一次，此后按 AI_JOB_SWEEP_MS 周期扫描；
 * 超过 AI_JOB_STALE_MS 没有心跳的 running 任务会被重新排队，
 * 并从最近检查点继续（已完成的 MCP 查询按签名复用）。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.GITHUB_PAGES_DEMO === "true") return;
  if (!process.env.DATABASE_URL) return;
  const globalStore = globalThis as typeof globalThis & {
    __lvjiAiJobRecovery?: boolean;
  };
  if (globalStore.__lvjiAiJobRecovery) return;
  globalStore.__lvjiAiJobRecovery = true;
  const [{ getDb }, { recoverAiJobs }, { runAiJobLoop }] = await Promise.all([
    import("@/db"),
    import("@/lib/ai/job-recovery"),
    import("@/lib/ai/jobs"),
  ]);
  const staleAfterMs = Number(process.env.AI_JOB_STALE_MS) || 360000;
  const sweepMs = Number(process.env.AI_JOB_SWEEP_MS) || 60000;
  const fallbackOrigin =
    process.env.INTERNAL_ORIGIN || "http://127.0.0.1:4173";
  const sweep = () => {
    void recoverAiJobs(getDb(), {
      staleAfterMs,
      fallbackOrigin,
      startLoop: (jobId, userId, auth, origin) => {
        void runAiJobLoop(jobId, userId, auth, origin).catch(() => undefined);
      },
    }).catch(() => undefined);
  };
  sweep();
  const timer = setInterval(sweep, sweepMs);
  timer.unref();
}