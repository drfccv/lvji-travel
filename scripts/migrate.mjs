/**
 * 生产迁移入口：用受版本控制的 drizzle/ 迁移升级数据库，替代运行时 push。
 *
 * - 全新数据库：按 journal 顺序应用全部迁移。
 * - 旧版 push 创建的数据库（有业务表、无迁移历史）：先校验现有结构与最新
 *   快照一致（缺列时拒绝启动并提示先用同版本代码执行一次 pnpm db:push），
 *   再把既有 journal 记录为已应用（baseline），之后增量迁移正常生效。
 *
 * 用法：DATABASE_URL=... node scripts/migrate.mjs
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[migrate] DATABASE_URL is required");
  process.exit(1);
}
const migrationsFolder = process.env.MIGRATIONS_FOLDER || "./drizzle";
const sql = postgres(url, { max: 1, connect_timeout: 15 });

async function assertSchemaMatchesSnapshot(journal) {
  const last = journal.entries[journal.entries.length - 1];
  const snapshotPath = path.join(
    migrationsFolder,
    "meta",
    `${String(last.idx).padStart(4, "0")}_snapshot.json`,
  );
  const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
  const rows = await sql`
    SELECT table_schema, table_name, column_name
    FROM information_schema.columns
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'drizzle')
  `;
  const existing = new Set(
    rows.map(
      (row) => `${row.table_schema}.${row.table_name}.${row.column_name}`,
    ),
  );
  const missing = [];
  for (const table of Object.values(snapshot.tables || {})) {
    const schemaName = table.schema || "public";
    for (const column of Object.keys(table.columns || {}))
      if (!existing.has(`${schemaName}.${table.name}.${column}`))
        missing.push(`${schemaName}.${table.name}.${column}`);
  }
  if (missing.length) {
    console.error(
      `[migrate] 现有数据库结构与迁移快照不一致，缺少：${missing.join(", ")}。` +
        "请先用同一版本代码执行一次 pnpm db:push 对齐结构，再启动基于迁移的镜像。",
    );
    process.exit(1);
  }
}

try {
  const journal = JSON.parse(
    readFileSync(path.join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  );
  const [historyTable] =
    await sql`SELECT to_regclass('drizzle.__drizzle_migrations') AS reg`;
  const [usersTable] = await sql`SELECT to_regclass('public.users') AS reg`;
  const applied = historyTable.reg
    ? Number(
        (
          await sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`
        )[0].count,
      )
    : 0;
  if (!applied && usersTable.reg) {
    await assertSchemaMatchesSnapshot(journal);
    await sql`CREATE SCHEMA IF NOT EXISTS drizzle`;
    await sql`
      CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `;
    for (const entry of journal.entries) {
      const migrationSql = readFileSync(
        path.join(migrationsFolder, `${entry.tag}.sql`),
        "utf8",
      );
      const hash = createHash("sha256").update(migrationSql).digest("hex");
      await sql`
        INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
        VALUES (${hash}, ${entry.when})
      `;
    }
    console.log(
      `[migrate] 检测到旧版 push 数据库，已将 ${journal.entries.length} 个既有迁移记录为已应用（baseline）。`,
    );
  }
  await migrate(drizzle(sql), { migrationsFolder });
  console.log("[migrate] 数据库已升级到最新版本。");
} catch (error) {
  console.error("[migrate] 迁移失败：", error?.message || error);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}