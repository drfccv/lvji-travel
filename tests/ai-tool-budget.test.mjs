import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const jobs = readFileSync(
  new URL("../lib/ai/jobs.ts", import.meta.url),
  "utf8",
);
const planner = readFileSync(
  new URL("../lib/ai/planner.ts", import.meta.url),
  "utf8",
);

test("conversation research is bounded by a round cap while format keeps its own budget", () => {
  assert.match(jobs, /CONVERSATION_MAX_TOOL_ROUNDS = 8/);
  assert.match(jobs, /conversationResearchComplete\(mode, context\.round \|\| 0\)/);
  assert.match(jobs, /轮上限，基于已有资料总结/);
  assert.match(jobs, /FORMAT_MAX_TOOL_ROUNDS = 4/);
  assert.match(jobs, /FORMAT_MAX_TOOL_CALLS = 24/);
  assert.match(jobs, /mode === "format"/);
});

test("AI jobs still bound model context size", () => {
  assert.match(jobs, /MAX_TOOL_RESULT_CHARS = 8000/);
  assert.match(jobs, /MAX_TOOL_HISTORY_CHARS = 96000/);
  assert.match(planner, /compressToolResult\(safeMcpResult\(result\), 8000\)/);
  assert.match(jobs, /compressToolResult\(x\.content, MAX_TOOL_RESULT_CHARS\)/);
});

test("AI jobs reuse duplicate tool calls without removing available tools", () => {
  assert.match(jobs, /buildToolCache\(context\)/);
  assert.match(jobs, /checkpointToolResult\(db, jobId, callSignature\(call\)/);
  assert.match(jobs, /pendingToolResults: undefined/);
  assert.match(jobs, /复用本任务中相同参数的既有结果/);
  assert.match(jobs, /FINISH_RESEARCH_TOOL/);
  assert.match(jobs, /job\.stage === "finalizing_itinerary"/);
  assert.match(jobs, /实时资料核验已经结束/);
  assert.match(jobs, /细节补充完成，开始按确认方案生成行程/);
  assert.match(jobs, /只允许为确认方案中的重点景点补充可靠介绍和直接对应图片/);
});
