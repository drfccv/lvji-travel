import type { McpServerConfig, McpTool } from "./types";
import { assertSafeMcpUrl } from "./security";
import { validateRollingGoTool, rollingGoDataWarnings } from "./rollinggo";

type Rpc = {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
};
type DiscoverOptions = { signal?: AbortSignal; fresh?: boolean };
type Handshake = { session?: string; protocolVersion: string };
type SessionState = Handshake & { at: number };

/**
 * 客户端实现的协议语义（initialize 握手 + mcp-session-id 会话头）。
 * 服务端可在 initialize 结果中协商其他版本（如 2025-11-25 / 2026-07-28
 * 的兼容模式），后续请求按协商结果携带 MCP-Protocol-Version 头。
 */
const REQUESTED_PROTOCOL_VERSION = "2025-06-18";
const SESSION_TTL_MS = 10 * 60 * 1000;
const TOOLS_CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_LIMIT = 64;

const sessionCache = new Map<string, SessionState>();
const toolsCache = new Map<string, { tools: McpTool[]; at: number }>();

function parseBody(text: string): Rpc {
  if (text.trim().startsWith("{")) return JSON.parse(text);
  const data = text
    .split(/\r?\n/)
    .filter((x) => x.startsWith("data:"))
    .map((x) => x.slice(5).trim())
    .filter(Boolean)
    .at(-1);
  if (!data) throw new Error("MCP_EMPTY_RESPONSE");
  return JSON.parse(data);
}
function endpoint(config: McpServerConfig) {
  const url = assertSafeMcpUrl(config.endpoint);
  if (config.authMode === "bearer" && config.apiKey && config.id === "tavily")
    url.searchParams.set("tavilyApiKey", config.apiKey);
  if (config.authMode === "bearer" && config.apiKey && config.id === "amap")
    url.searchParams.set("key", config.apiKey);
  return url.toString();
}
function cacheKey(config: McpServerConfig) {
  return `${config.id}|${config.authMode}|${config.apiKey || config.authHeader || ""}|${config.endpoint}`;
}
function headers(
  config: McpServerConfig,
  session?: string,
  protocolVersion?: string,
) {
  const h: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (session) h["mcp-session-id"] = session;
  if (protocolVersion) h["mcp-protocol-version"] = protocolVersion;
  if (
    config.authMode === "bearer" &&
    config.apiKey &&
    config.id !== "tavily" &&
    config.id !== "amap"
  )
    h.authorization = `Bearer ${config.apiKey}`;
  if (config.authMode === "authorization" && config.authHeader)
    h.authorization = config.authHeader;
  return h;
}
async function post(
  config: McpServerConfig,
  body: Rpc,
  session?: string,
  expectResponse = true,
  protocolVersion?: string,
  signal?: AbortSignal,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const relayAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", relayAbort, { once: true });
  }
  try {
    const response = await fetch(endpoint(config), {
      method: "POST",
      headers: headers(config, session, protocolVersion),
      body: JSON.stringify(body),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400)
      throw new Error("MCP_REDIRECT_BLOCKED");
    if (!response.ok) throw new Error(`MCP_HTTP_${response.status}`);
    const nextSession = response.headers.get("mcp-session-id") || session;
    if (!expectResponse || response.status === 202 || response.status === 204)
      return { message: {} as Rpc, session: nextSession };
    const text = await response.text();
    if (!text.trim() && !body.id) return { message: {} as Rpc, session: nextSession };
    return { message: parseBody(text), session: nextSession };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", relayAbort);
  }
}
async function handshake(
  config: McpServerConfig,
  signal?: AbortSignal,
): Promise<Handshake> {
  const init = await post(
    config,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: REQUESTED_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "lvji-mcp-gateway", version: "1.0.0" },
      },
    },
    undefined,
    true,
    undefined,
    signal,
  );
  if (init.message.error)
    throw new Error(init.message.error.message || "MCP_INITIALIZE_FAILED");
  const negotiated = (
    init.message.result as { protocolVersion?: string } | undefined
  )?.protocolVersion;
  const protocolVersion =
    typeof negotiated === "string" && negotiated
      ? negotiated
      : REQUESTED_PROTOCOL_VERSION;
  await post(
    config,
    { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
    init.session, false, protocolVersion, signal,
  );
  return { session: init.session, protocolVersion };
}
function rememberSession(key: string, state: Handshake) {
  // 无会话 ID（无状态服务端）不缓存，保持逐次握手，行为与旧版一致。
  if (!state.session) return;
  sessionCache.set(key, { ...state, at: Date.now() });
  if (sessionCache.size > CACHE_LIMIT) {
    const oldest = sessionCache.keys().next().value;
    if (oldest !== undefined) sessionCache.delete(oldest);
  }
}
function cachedSession(key: string) {
  const entry = sessionCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > SESSION_TTL_MS) {
    sessionCache.delete(key);
    return undefined;
  }
  return entry;
}
export async function discoverTools(
  config: McpServerConfig,
  options: DiscoverOptions = {},
): Promise<McpTool[]> {
  const key = cacheKey(config);
  if (!options.fresh) {
    const cached = toolsCache.get(key);
    if (cached && Date.now() - cached.at < TOOLS_CACHE_TTL_MS)
      return cached.tools;
  }
  const { session, protocolVersion } = await handshake(config, options.signal);
  const listed = await post(
    config,
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    session,
    true,
    protocolVersion,
    options.signal,
  );
  if (listed.message.error)
    throw new Error(listed.message.error.message || "MCP_TOOLS_FAILED");
  const tools = (listed.message.result as { tools?: McpTool[] })?.tools || [];
  toolsCache.set(key, { tools, at: Date.now() });
  if (toolsCache.size > CACHE_LIMIT) {
    const oldest = toolsCache.keys().next().value;
    if (oldest !== undefined) toolsCache.delete(oldest);
  }
  rememberSession(key, { session, protocolVersion });
  return tools;
}
export async function callTool(
  config: McpServerConfig,
  name: string,
  args: Record<string, unknown>,
) {
  if (!config.enabled || config.permission === "deny")
    throw new Error("MCP_TOOL_FORBIDDEN");
  validateRollingGoTool(config.id, name, args);
  const key = cacheKey(config);
  const reused = cachedSession(key);
  let state: SessionState | undefined = reused;
  if (!state) {
    const fresh = await handshake(config);
    rememberSession(key, fresh);
    state = cachedSession(key);
  }
  const invoke = (current?: SessionState) =>
    post(
      config,
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name, arguments: args },
      },
      current?.session,
      true,
      current?.protocolVersion || REQUESTED_PROTOCOL_VERSION,
    );
  let result: Awaited<ReturnType<typeof post>>;
  try {
    result = await invoke(state);
  } catch (error) {
    // 复用会话失效（服务端重启等，规范约定返回 404）：重新握手后仅重试一次。
    if (
      reused &&
      error instanceof Error &&
      /^MCP_HTTP_(400|404)$/.test(error.message)
    ) {
      sessionCache.delete(key);
      const fresh = await handshake(config);
      rememberSession(key, fresh);
      state = cachedSession(key);
      result = await invoke(state);
    } else throw error;
  }
  if (result.message.error)
    throw new Error(result.message.error.message || "MCP_CALL_FAILED");
  return {
    data: result.message.result,
    warnings: rollingGoDataWarnings(config.id, name),
    source: {
      provider: config.name,
      verifiedAt: new Date().toISOString(),
      freshness: name === "searchHotels" ? "display-rate" : "live-query",
    },
  };
}