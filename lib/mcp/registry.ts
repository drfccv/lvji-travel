import type { McpProviderId, McpServerConfig } from "./types";

export const providerDefaults = (): Record<McpProviderId, McpServerConfig> => ({
  rail12306: {
    id: "rail12306",
    name: "12306",
    endpoint: process.env.MCP_12306_URL || "",
    homepage: "https://github.com/drfccv/mcp-server-12306",
    apiKey: process.env.MCP_12306_API_KEY || "",
    authMode: process.env.MCP_12306_API_KEY ? "bearer" : "none",
    enabled: false,
    permission: "readonly",
    source: "builtin",
  },
  searxng: {
    id: "searxng",
    name: "SearXNG 搜索",
    endpoint: process.env.MCP_SEARXNG_URL || "",
    homepage: "https://github.com/ihor-sokoliuk/mcp-searxng",
    authMode: "none",
    enabled: false,
    permission: "readonly",
    source: "builtin",
  },
  amap: {
    id: "amap",
    name: "高德地图",
    endpoint: process.env.MCP_AMAP_URL || "https://mcp.amap.com/mcp",
    apiKey: process.env.AMAP_WEB_SERVICE_KEY || "",
    authMode: process.env.AMAP_WEB_SERVICE_KEY ? "bearer" : "none",
    enabled: true,
    permission: "readonly",
    source: "builtin",
  },
  tavily: {
    id: "tavily",
    name: "Tavily 搜索",
    endpoint: process.env.MCP_TAVILY_URL || "https://mcp.tavily.com/mcp/",
    apiKey: process.env.TAVILY_API_KEY || "",
    authMode: process.env.TAVILY_API_KEY ? "bearer" : "none",
    enabled: true,
    permission: "readonly",
    source: "builtin",
  },
  dida: {
    id: "dida",
    name: "RollingGo 道旅酒店",
    endpoint: process.env.MCP_DIDA_URL || "https://mcp.rollinggo.cn/mcp",
    apiKey: process.env.DIDA_API_KEY || process.env.ROLLINGGO_API_KEY || "",
    authMode:
      process.env.DIDA_API_KEY || process.env.ROLLINGGO_API_KEY
        ? "bearer"
        : "none",
    enabled: true,
    permission: "readonly",
    source: "builtin",
  },
  didaFlight: {
    id: "didaFlight",
    name: "RollingGo 道旅机票",
    endpoint:
      process.env.MCP_DIDA_FLIGHT_URL || "https://mcp.rollinggo.cn/mcp/flight",
    apiKey: process.env.DIDA_API_KEY || process.env.ROLLINGGO_API_KEY || "",
    authMode:
      process.env.DIDA_API_KEY || process.env.ROLLINGGO_API_KEY
        ? "bearer"
        : "none",
    enabled: true,
    permission: "readonly",
    source: "builtin",
  },
});
