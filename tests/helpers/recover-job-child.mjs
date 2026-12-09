/** 子进程 B：模拟重启后的服务进程，先恢复再续跑，输出最终状态。 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../../db/schema.ts";
import { aiJobs } from "../../db/schema.ts";
import { recoverAiJobs } from "../../lib/ai/job-recovery.ts";
import { runAiJobLoop } from "../../lib/ai/jobs.ts";

const [jobId] = process.argv.slice(2);
const sql = postgres(process.env.DATABASE_URL, { max: 4, idle_timeout: 5 });
const db = drizzle(sql, { schema });
const loops = [];
const summary = await recoverAiJobs(db, {
  staleAfterMs: 0,
  fallbackOrigin: "http://127.0.0.1:4173",
  startLoop: (id, userId, auth, origin) => {
    if (id !== jobId) return;
    loops.push(runAiJobLoop(id, userId, auth, origin));
  },
});
await Promise.all(loops);
const job = (
  await db.select().from(aiJobs).where(eq(aiJobs.id, jobId)).limit(1)
)[0];
console.log(
  JSON.stringify({
    summary,
    status: job?.status,
    stage: job?.stage,
    error: job?.error,
  }),
);
await sql.end({ timeout: 2 });
process.exit(job?.status === "completed" ? 0 : 1);