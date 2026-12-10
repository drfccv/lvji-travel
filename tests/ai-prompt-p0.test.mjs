import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { conversationResearchComplete } from "../lib/ai/jobs.ts";

/**
 * 提示词侧 P0 修复的回归测试：
 * 1. conversation 轮次上限（纯函数边界 + 接线断言）；
 * 2. format 阶段暴露已有元数据，防止重复查询与 metadata 整体替换丢字段。
 */
test("conversation round cap boundaries", () => {
  assert.equal(conversationResearchComplete("conversation", 0), false);
  assert.equal(conversationResearchComplete("conversation", 7), false);
  assert.equal(conversationResearchComplete("conversation", 8), true);
  assert.equal(conversationResearchComplete("conversation", 30), true);
  assert.equal(conversationResearchComplete("format", 100), false);
  assert.equal(conversationResearchComplete(undefined, 100), false);
});

test("capped conversation falls back to a tool-free summary call", () => {
  const jobs = readFileSync(
    new URL("../lib/ai/jobs.ts", import.meta.url),
    "utf8",
  );
  assert.match(jobs, /实时查询已达 \$\{CONVERSATION_MAX_TOOL_ROUNDS\} 轮上限，不再提供工具/);
  assert.match(jobs, /未能核实的内容必须明确标注为估算/);
  assert.match(jobs, /实时查询轮次已用尽/);
});

test("format stage exposes existing metadata and warns about wholesale replacement", () => {
  const planner = readFileSync(
    new URL("../lib/ai/planner.ts", import.meta.url),
    "utf8",
  );
  assert.match(planner, /mode === "format" && item\.metadata/);
  assert.match(planner, /metadata\.introduction 非空即已有简介/);
  assert.match(planner, /metadata\.imageUrl 非空即已有主图/);
  assert.match(planner, /整体替换而非合并/);
  const jobs = readFileSync(
    new URL("../lib/ai/jobs.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    jobs,
    /metadata\.introduction 或 metadata\.imageUrl 已非空的项目视为已有资料/,
  );
});