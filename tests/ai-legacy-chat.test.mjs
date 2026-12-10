import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/**
 * 遗留 /api/ai/chat 路由已下线：前端唯一 AI 入口是 /api/ai/jobs。
 * 该路由曾在 env 兜底分支直接读取 settings.provider / settings.model，
 * settings 为 undefined 时抛 TypeError；下线后不得再出现同类无守卫读取。
 */
test("legacy ai chat route stays removed", () => {
  assert.equal(
    existsSync(path.join(root, "app/api/ai/chat/route.ts")),
    false,
  );
});

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (/\.(ts|tsx)$/.test(entry.name)) yield full;
  }
}

test("no source file references the removed chat endpoint", () => {
  for (const dir of ["app", "lib"]) {
    for (const file of sourceFiles(path.join(root, dir))) {
      const source = readFileSync(file, "utf8");
      assert.ok(
        !source.includes("api/ai/chat"),
        `${file} still references api/ai/chat`,
      );
    }
  }
});

test("remaining aiSettings consumers guard the env fallback path", () => {
  const settingsRoute = readFileSync(
    path.join(root, "app/api/ai/settings/route.ts"),
    "utf8",
  );
  // POST 连接测试必须先守卫 row 再读取 provider/model。
  assert.match(settingsRoute, /if \(!row\?\.encryptedApiKey\)/);
  // GET 无记录时返回 defaults，而不是读取 undefined。
  assert.match(settingsRoute, /\{ \.\.\.defaults, configured: false/);
  const planner = readFileSync(
    path.join(root, "lib/ai/planner.ts"),
    "utf8",
  );
  // runtime() 的 env 兜底必须显式给出 provider，不得依赖 settings 行。
  assert.match(planner, /provider: "openai-compatible"/);
});