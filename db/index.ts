import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

const globalDatabase = globalThis as typeof globalThis & {
  lvjiSql?: ReturnType<typeof postgres>;
};

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_REQUIRED");
  globalDatabase.lvjiSql ??= postgres(url, {
    max: Number(process.env.DATABASE_POOL_SIZE || 10),
    idle_timeout: 20,
    connect_timeout: 10,
  });
  return globalDatabase.lvjiSql;
}

export function getDb() {
  return drizzle(getSql(), { schema });
}

export type Database = ReturnType<typeof getDb>;
