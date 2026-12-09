/** 子进程 A：正常启动任务执行循环，模拟「生成途中」的服务进程。 */
import { runAiJobLoop } from "../../lib/ai/jobs.ts";

const [jobId, userId] = process.argv.slice(2);
await runAiJobLoop(jobId, userId, {}, "http://127.0.0.1:4173");
process.exit(0);