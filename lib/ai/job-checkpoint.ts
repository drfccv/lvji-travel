import { eq } from "drizzle-orm";
import type { Database } from "@/db";
import { aiJobs } from "@/db/schema";
import type { JobContext } from "./planner";

/**
 * AI 任务的工具调用检查点。
 *
 * calling_mcp 阶段可能同时执行多个 MCP 查询；每个查询成功返回后立即把结果
 * 写入 contextJson.pendingToolResults。进程重启后重新进入该阶段时，已完成
 * 的查询直接复用，不会重复执行。
 */

export type ToolTrace = {
  serverId: string;
  provider: string;
  tool: string;
  status: "success" | "error";
  durationMs: number;
  error?: string;
};

export type ToolCheckpoint = { content: string; trace?: ToolTrace | null };

export const callSignature = (call: {
  function: { name: string; arguments: string };
}) => `${call.function.name}:${call.function.arguments}`;

/** 从已持久化的历史消息与检查点中重建「签名 → 结果」缓存。 */
export function buildToolCache(context: JobContext): Map<string, string> {
  const cached = new Map<string, string>();
  const history = context.history || [];
  for (let index = 0; index < history.length; index++) {
    const message = history[index];
    if (message.role !== "assistant" || !message.tool_calls?.length) continue;
    for (const call of message.tool_calls) {
      const toolResult = history
        .slice(index + 1)
        .find(
          (candidate) =>
            candidate.role === "tool" && candidate.tool_call_id === call.id,
        );
      if (toolResult?.content) cached.set(callSignature(call), toolResult.content);
    }
  }
  for (const [signature, result] of Object.entries(
    context.pendingToolResults || {},
  ))
    if (result?.content && !cached.has(signature))
      cached.set(signature, result.content);
  return cached;
}

/** 单个工具调用成功后立即落盘；行锁保证并行检查点互不覆盖。 */
export async function checkpointToolResult(
  db: Database,
  jobId: string,
  signature: string,
  result: ToolCheckpoint,
) {
  await db.transaction(async (tx) => {
    const row = (
      await tx
        .select({ contextJson: aiJobs.contextJson, status: aiJobs.status })
        .from(aiJobs)
        .where(eq(aiJobs.id, jobId))
        .for("update")
        .limit(1)
    )[0];
    if (!row || row.status !== "running") return;
    const context = JSON.parse(row.contextJson || "{}") as JobContext;
    await tx
      .update(aiJobs)
      .set({
        contextJson: JSON.stringify({
          ...context,
          pendingToolResults: {
            ...(context.pendingToolResults || {}),
            [signature]: result,
          },
        }),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(aiJobs.id, jobId));
  });
}