/**
 * 仅替换网络边界的 planner 替身（LVJI_TEST_PLANNER_STUB=1 时由 hooks.mjs
 * 重定向 lib/ai/jobs.ts 的 "./planner" 导入）。状态机、检查点与恢复逻辑
 * 仍走真实代码；MCP 调用次数记入 stub_mcp_calls 表供断言。
 */
import postgres from "postgres";

export * from "../../lib/ai/planner.ts";

const sql = postgres(process.env.DATABASE_URL, {
  max: 2,
  idle_timeout: 5,
  connect_timeout: 10,
});
const SLOW_MS = Number(process.env.LVJI_TEST_SLOW_MS || 15000);

const catalog = [
  {
    alias: "fast_query",
    providerId: "stub",
    providerName: "StubProvider",
    toolName: "fast",
    description: "快速查询",
    inputSchema: { type: "object", properties: {} },
  },
  {
    alias: "slow_query",
    providerId: "stub",
    providerName: "StubProvider",
    toolName: "slow",
    description: "慢速查询",
    inputSchema: { type: "object", properties: {} },
  },
];

export async function runtime() {
  return {};
}

export async function discover() {
  return catalog;
}

export async function modelCall(_rt, messages) {
  const hasToolResults = messages.some((message) => message.role === "tool");
  if (hasToolResults)
    return {
      content: "查询完成，这是基于实时结果的回复。",
      reasoningContent: "",
      toolCalls: [],
    };
  return {
    content: "",
    reasoningContent: "",
    toolCalls: [
      {
        id: "call_fast_1",
        type: "function",
        function: { name: "fast_query", arguments: '{"q":"fast"}' },
      },
      {
        id: "call_slow_1",
        type: "function",
        function: { name: "slow_query", arguments: '{"q":"slow"}' },
      },
    ],
  };
}

export async function executeTools(_request, _catalog, calls, onResult) {
  return Promise.all(
    calls.map(async (call) => {
      const signature = `${call.function.name}:${call.function.arguments}`;
      await sql`INSERT INTO stub_mcp_calls (signature, calls) VALUES (${signature}, 1) ON CONFLICT (signature) DO UPDATE SET calls = stub_mcp_calls.calls + 1`;
      if (call.function.name === "slow_query")
        await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      const output = {
        id: call.id,
        content: JSON.stringify({ ok: true, tool: call.function.name }),
        trace: {
          serverId: "stub",
          provider: "StubProvider",
          tool: call.function.name,
          status: "success",
          durationMs: 1,
        },
      };
      if (onResult) await onResult(call, output);
      return output;
    }),
  );
}