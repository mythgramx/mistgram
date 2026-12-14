/**
 * SQLite access layer.
 *
 * Primary driver: Node's built-in `node:sqlite` (no native build, best cross-OS portability).
 * Fallback: the standard `sqlite3` package when `node:sqlite` is unavailable (older Node).
 * `better-sqlite3` is intentionally never used.
 */
export interface SqliteDb {
  readonly version: string;
  readonly driver: string;
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<void>;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  close(): Promise<void>;
}

const PRAGMAS = [
  "PRAGMA journal_mode=WAL",
  "PRAGMA synchronous=NORMAL",
  "PRAGMA temp_store=MEMORY",
  "PRAGMA cache_size=-131072",
  "PRAGMA mmap_size=536870912",
  "PRAGMA busy_timeout=10000",
  "PRAGMA wal_autocheckpoint=4000",
  "PRAGMA foreign_keys=ON",
];

function normalizeParams(params: unknown[] = []): unknown[] {
  return params.map((v) => {
    if (typeof v === "boolean") return v ? 1 : 0;
    if (v === undefined) return null;
    return v;
  });
}

async function openNodeSqlite(file: string): Promise<SqliteDb | null> {
  let mod: typeof import("node:sqlite");
  try {
    mod = await import("node:sqlite");
  } catch {
    return null;
  }
  const DatabaseSync = (mod as unknown as { DatabaseSync?: new (p: string) => any }).DatabaseSync;
  if (!DatabaseSync) return null;

  const db = new DatabaseSync(file);
  for (const pragma of PRAGMAS) db.exec(pragma);
  const row = db.prepare("select sqlite_version() as v").get() as { v: string };
  const statements = new Map<string, any>();
  const prep = (sql: string) => {
    let stmt = statements.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      statements.set(sql, stmt);
    }
    return stmt;
  };

  return {
    version: row?.v ?? "unknown",
    driver: "node:sqlite",
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params) {
      prep(sql).run(...normalizeParams(params));
    },
    async all<T>(sql: string, params?: unknown[]) {
      return prep(sql).all(...normalizeParams(params)) as T[];
    },
    async get<T>(sql: string, params?: unknown[]) {
      return prep(sql).get(...normalizeParams(params)) as T | undefined;
    },
    async close() {
      statements.clear();
      db.close();
    },
  };
}

async function openSqlite3(file: string): Promise<SqliteDb | null> {
  let sqlite3: any;
  try {
    sqlite3 = (await import("sqlite3" as string)).default ?? (await import("sqlite3" as string));
  } catch {
    return null;
  }
  const db = await new Promise<any>((res, rej) => {
    const conn = new sqlite3.Database(file, (err: Error | null) => (err ? rej(err) : res(conn)));
  });
  const call = (method: string, sql: string, params: unknown[] = []) =>
    new Promise<any>((res, rej) => {
      db[method](sql, normalizeParams(params), (err: Error | null, out: unknown) => (err ? rej(err) : res(out)));
    });
  for (const pragma of PRAGMAS) await call("exec", pragma);
  const version = (await call("get", "select sqlite_version() as v"))?.v ?? "unknown";
  return {
    version,
    driver: "sqlite3",
    exec: async (sql) => void (await call("exec", sql)),
    run: async (sql, params) => void (await call("run", sql, params)),
    all: (sql, params) => call("all", sql, params),
    get: (sql, params) => call("get", sql, params),
    close: () =>
      new Promise<void>((res, rej) => db.close((err: Error | null) => (err ? rej(err) : res()))),
  };
}

export async function openSqlite(file: string): Promise<SqliteDb> {
  const db = (await openNodeSqlite(file)) ?? (await openSqlite3(file));
  if (!db) throw new Error("No SQLite driver available: node:sqlite and sqlite3 both failed to load");
  return db;
}
