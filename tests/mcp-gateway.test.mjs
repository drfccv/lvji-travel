import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { callTool, discoverTools } from "../lib/mcp/gateway.ts";
import { rollingGoDataWarnings } from "../lib/mcp/rollinggo.ts";

/**
 * 网关行为测试：只 stub fetch 网络边界，握手 / 会话复用 / 版本协商 /
 * 缓存 / 失效重试走真实代码。每个用例使用独立 endpoint 隔离模块级缓存。
 */
const config = (path) => ({
  id: "test",
  name: "StubProvider",
  endpoint: `https://mcp.example.com/${path}`,
  authMode: "none",
  enabled: true,
  permission: "readonly",
  source: "custom",
});

function makeServer({
  protocolVersion = "2025-06-18",
  failFirstCallWith = null,
} = {}) {
  const state = { initialized: 0, listed: 0, called: 0, requests: [] };
  const handler = async (_url, init) => {
    if (init.signal?.aborted)
      throw new DOMException("The operation was aborted", "AbortError");
    const body = JSON.parse(init.body);
    state.requests.push({ method: body.method, headers: init.headers });
    if (body.method === "initialize") {
      state.initialized += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion,
            capabilities: {},
            serverInfo: { name: "stub", version: "1.0" },
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": `sess-${state.initialized}`,
          },
        },
      );
    }
    if (body.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (body.method === "tools/list") {
      state.listed += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [
              {
                name: "echo",
                description: "回声测试",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (body.method === "tools/call") {
      state.called += 1;
      if (failFirstCallWith && state.called === 1)
        return new Response("session expired", { status: failFirstCallWith });
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: "ok" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("unknown method", { status: 400 });
  };
  return { state, handler };
}

function stubFetch(t, handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => {
    globalThis.fetch = original;
  });
}

test("callTool reuses the discovery session instead of re-initializing", async (t) => {
  const server = makeServer();
  stubFetch(t, server.handler);
  const cfg = config("reuse");
  const tools = await discoverTools(cfg);
  assert.equal(tools.length, 1);
  assert.equal(server.state.initialized, 1);
  const result = await callTool(cfg, "echo", {});
  assert.ok(result.data);
  assert.equal(server.state.initialized, 1, "不应再次 initialize");
  assert.equal(server.state.called, 1);
  const call = server.state.requests.find((r) => r.method === "tools/call");
  assert.equal(call.headers["mcp-session-id"], "sess-1");
  assert.equal(call.headers["mcp-protocol-version"], "2025-06-18");
});

test("negotiated protocol version is echoed in subsequent requests", async (t) => {
  const server = makeServer({ protocolVersion: "2025-11-25" });
  stubFetch(t, server.handler);
  const cfg = config("negotiate");
  await discoverTools(cfg);
  await callTool(cfg, "echo", {});
  const listed = server.state.requests.find((r) => r.method === "tools/list");
  const call = server.state.requests.find((r) => r.method === "tools/call");
  assert.equal(listed.headers["mcp-protocol-version"], "2025-11-25");
  assert.equal(call.headers["mcp-protocol-version"], "2025-11-25");
});

test("expired reused session triggers one re-handshake and retry", async (t) => {
  const server = makeServer({ failFirstCallWith: 404 });
  stubFetch(t, server.handler);
  const cfg = config("expired");
  await discoverTools(cfg);
  const result = await callTool(cfg, "echo", {});
  assert.ok(result.data);
  assert.equal(server.state.initialized, 2, "失效后应重新握手一次");
  assert.equal(server.state.called, 2, "tools/call 仅重试一次");
  const calls = server.state.requests.filter((r) => r.method === "tools/call");
  assert.equal(calls[0].headers["mcp-session-id"], "sess-1");
  assert.equal(calls[1].headers["mcp-session-id"], "sess-2");
});

test("tools/list is cached within TTL and fresh option bypasses the cache", async (t) => {
  const server = makeServer();
  stubFetch(t, server.handler);
  const cfg = config("cache");
  await discoverTools(cfg);
  await discoverTools(cfg);
  assert.equal(server.state.listed, 1, "TTL 内应命中缓存");
  await discoverTools(cfg, { fresh: true });
  assert.equal(server.state.listed, 2, "fresh 应强制重新发现");
});

test("aborted discovery signal rejects the request", async (t) => {
  const server = makeServer();
  stubFetch(t, server.handler);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    discoverTools(config("abort"), { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(server.state.initialized, 0);
});

test("permission and RollingGo validation still run before any network call", async (t) => {
  stubFetch(t, async () => {
    throw new Error("NETWORK_SHOULD_NOT_BE_CALLED");
  });
  await assert.rejects(
    callTool({ ...config("deny"), permission: "deny" }, "echo", {}),
    /MCP_TOOL_FORBIDDEN/,
  );
  await assert.rejects(
    callTool({ ...config("dida"), id: "dida" }, "searchHotels", {}),
    /ROLLINGGO_HOTEL_SEARCH_INVALID/,
  );
  await assert.rejects(
    callTool({ ...config("dida-order"), id: "dida" }, "getHotelOrderDetail", {}),
    /ROLLINGGO_ORDER_NO_REQUIRED/,
  );
});

test("RollingGo v2.3 order and booking tools carry data warnings", () => {
  assert.ok(
    rollingGoDataWarnings("dida", "searchHotelOrders").some((warning) =>
      warning.includes("getHotelOrderDetail"),
    ),
  );
  assert.ok(
    rollingGoDataWarnings("dida", "getHotelOrderDetail").some((warning) =>
      warning.includes("敏感信息"),
    ),
  );
  assert.ok(
    rollingGoDataWarnings("dida", "createHotelBookingWithPaymentURL").some(
      (warning) => warning.includes("真实预订"),
    ),
  );
  assert.ok(
    rollingGoDataWarnings("dida", "hotelPriceConfirm").some((warning) =>
      warning.includes("时效性"),
    ),
  );
});

test("registry and planner stay aligned with current upstream tool names", () => {
  const planner = readFileSync(
    new URL("../lib/ai/planner.ts", import.meta.url),
    "utf8",
  );
  assert.match(planner, /maps_direction_driving/);
  assert.match(planner, /query-tickets/);
  assert.match(planner, /get-train-route-stations/);
  // RollingGo v2.3：API Key 3 工具 + OAuth 2.0 新增 4 工具 + 机票 2 工具。
  for (const name of [
    "searchHotels",
    "getHotelDetail",
    "getHotelSearchTags",
    "hotelPriceConfirm",
    "searchHotelOrders",
    "getHotelOrderDetail",
    "createHotelBookingWithPaymentURL",
    "searchAirports",
    "searchFlights",
  ])
    assert.ok(planner.includes(`"${name}"`), name);
  assert.match(planner, /\.slice\(0, 10\)/);
  assert.match(planner, /MCP_DISCOVERY_TIMEOUT/);
  const registry = readFileSync(
    new URL("../lib/mcp/registry.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(registry, /knownToolSchemas/);
  const testRoute = readFileSync(
    new URL("../app/api/mcp/servers/[id]/test/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(testRoute, /fresh: true/);
});