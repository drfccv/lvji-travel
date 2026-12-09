import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(fileURLToPath(import.meta.url), "../../..");

/**
 * Lets node --test import the app's TypeScript modules directly:
 * - resolves the "@/..." alias to the project root
 * - retries extensionless relative imports with ".ts" / "/index.ts"
 */
export async function resolve(specifier, context, nextResolve) {
  if (
    process.env.LVJI_TEST_PLANNER_STUB &&
    specifier === "./planner" &&
    context.parentURL &&
    fileURLToPath(context.parentURL)
      .replaceAll("\\", "/")
      .endsWith("/lib/ai/jobs.ts")
  ) {
    return nextResolve(
      pathToFileURL(path.join(root, "tests/helpers/planner-stub.mjs")).href,
      context,
    );
  }
  const mapped = specifier.startsWith("@/")
    ? pathToFileURL(path.join(root, specifier.slice(2))).href
    : specifier;
  try {
    return await nextResolve(mapped, context);
  } catch (error) {
    const isRelative =
      mapped.startsWith(".") || mapped.startsWith("file:") || path.isAbsolute(mapped);
    if (!isRelative) throw error;
    const target = mapped.startsWith("file:")
      ? fileURLToPath(mapped)
      : path.resolve(
          context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : root,
          mapped,
        );
    for (const candidate of [
      `${target}.ts`,
      `${target}.tsx`,
      path.join(target, "index.ts"),
    ]) {
      if (existsSync(candidate))
        return nextResolve(pathToFileURL(candidate).href, context);
    }
    throw error;
  }
}