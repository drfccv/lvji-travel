import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isFullPlanAnswer,
  isStructuralOnlyTweak,
} from "../lib/ai/dispatch.ts";
import { compressToolResult } from "../lib/ai/tool-result.ts";

/**
 * 提示词侧 P1/P2 修复的回归测试：
 * P1-1 纯结构调整不强制工具调用；P1-2 完整性校验改由意图与确认方案驱动；
 * P1-3 conversation 提示词分节；P2-1 示例 sourceType 去偏置；
 * P2-2 工具结果按字段压缩替代硬截断。
 */
test("structural-only tweaks are detected with high precision", () => {
  for (const prompt of [
    "把第二天出发时间改成9点",
    "第二天和第三天顺序对调",
    "预算改成8000",
    "把午餐时间推迟半小时",
    "锁定第二天所有项目",
    "把行程节奏放慢一点",
  ])
    assert.equal(isStructuralOnlyTweak(prompt), true, prompt);
  for (const prompt of [
    "帮我规划完整的三日行程",
    "把第二天下午换成室内景点",
    "加一个附近的餐厅",
    "调整一下",
    "把故宫改成颐和园",
    "把门票价格改一下",
    "推荐一个适合晚上的景点",
    "",
  ])
    assert.equal(isStructuralOnlyTweak(prompt), false, prompt);
});

test("full-plan detection uses the confirmed answer, not prompt keywords", () => {
  const fullPlan =
    [
      "第一天：上午抵达苏州，游览拙政园，下午苏州博物馆，晚上平江路。",
      "第二天：上午虎丘，下午寒山寺，晚上山塘街。",
      "第三天：上午同里古镇，下午返程。",
    ].join("\n") + "交通与预算说明：".padEnd(600, "略");
  assert.equal(isFullPlanAnswer(fullPlan), true);
  assert.equal(isFullPlanAnswer("把第二天出发时间改成9点，其余保持不变。"), false);
  assert.equal(
    isFullPlanAnswer("第二天详细安排：".padEnd(700, "上午游览拙政园，下午苏州博物馆。")),
    false,
  );
  // 中文数字与 Day N 指同一天时不得重复计数。
  const sameDay =
    "第一天：上午外滩，下午豫园。\nDay 1: evening Nanjing Road.".padEnd(
      700,
      "补充说明。",
    );
  assert.equal(isFullPlanAnswer(sameDay), false);
  assert.equal(isFullPlanAnswer(""), false);
});

test("compressToolResult keeps valid JSON within budget and preserves reference fields", () => {
  const url = "https://store.is.autonavi.com/showpic/abcdef1234567890";
  const big = {
    pois: Array.from({ length: 30 }, (_, i) => ({
      id: `B0FF${i}`,
      name: `地点${i}`,
      introduction: "很长的介绍".repeat(200),
      imageUrl: `${url}?i=${i}`,
      polyline: "x".repeat(5000),
    })),
  };
  const raw = JSON.stringify(big);
  assert.ok(raw.length > 8000);
  const out = compressToolResult(raw, 8000);
  assert.ok(out.length <= 8000);
  const parsed = JSON.parse(out);
  assert.ok(Array.isArray(parsed.pois));
  assert.ok(parsed.pois.length < 30);
  assert.equal(parsed.pois[0].imageUrl, `${url}?i=0`);
  assert.equal(parsed.pois[0].id, "B0FF0");
  assert.ok(
    parsed.pois.some(
      (item) => typeof item === "string" && item.includes("omitted"),
    ),
  );
  assert.ok(!("polyline" in parsed.pois[0]));
});

test("compressToolResult passes short content through and bounds non-JSON text", () => {
  assert.equal(compressToolResult('{"ok":true}', 8000), '{"ok":true}');
  const out = compressToolResult("x".repeat(20000), 8000);
  assert.ok(out.length <= 8000);
  assert.ok(out.endsWith("…[text-truncated]"));
});

test("extreme reference-heavy payloads still respect the hard budget", () => {
  const huge = {
    urls: Array.from(
      { length: 200 },
      (_, i) => `https://example.com/${"a".repeat(1500)}?i=${i}`,
    ),
  };
  const out = compressToolResult(JSON.stringify(huge), 8000);
  assert.ok(out.length <= 8000);
  JSON.parse(out);
});

test("P1/P2 source wiring contracts", () => {
  const jobs = readFileSync(
    new URL("../lib/ai/jobs.ts", import.meta.url),
    "utf8",
  );
  const planner = readFileSync(
    new URL("../lib/ai/planner.ts", import.meta.url),
    "utf8",
  );
  // P1-1：纯结构调整走 auto，不再一刀切 required。
  assert.match(jobs, /isStructuralOnlyTweak\(job\.prompt\)/);
  assert.match(jobs, /!structuralOnly/);
  assert.match(jobs, /纯结构调整（时间、顺序、时长、预算等）/);
  // P1-2：完整性校验由意图与确认方案驱动，不再猜测固定 prompt。
  assert.doesNotMatch(planner, /\/完整\|生成\|规划\|补全\|一键\//);
  assert.match(planner, /isFullPlanAnswer\(scope\.confirmedAnswer \|\| ""\)/);
  assert.match(jobs, /intent: context\.dispatchIntent/);
  assert.doesNotMatch(jobs, /assertUsefulPlan\(\s*job\.tripId,\s*job\.prompt/);
  // P1-3：conversation 提示词分节。
  for (const heading of [
    "## 角色与工具",
    "## 本次任务",
    "## 排程与交通",
    "## 预算",
    "## 介绍与图片",
    "## 输出边界",
    "## 当前行程",
  ])
    assert.ok(planner.includes(heading), heading);
  // P2-1：示例不再恒为 mcp_verified。
  assert.doesNotMatch(planner, /"sourceType":"mcp_verified"/);
  assert.match(planner, /不得照抄示例值（尤其是 sourceType）/);
  // P2-2：两处工具结果入口都走按字段压缩。
  assert.match(planner, /compressToolResult\(safeMcpResult\(result\), 8000\)/);
  assert.match(jobs, /compressToolResult\(x\.content, MAX_TOOL_RESULT_CHARS\)/);
});