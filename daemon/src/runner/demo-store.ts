import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DemoStateSchema, type DemoState } from "@ash/shared";
import { getAuditsDbPath } from "../config/paths";
import type { RunnerBackend } from "./types";

export interface DemoRecord {
  programSlug: string;
  projectId: string;
  backend: RunnerBackend | null;
  containerName: string | null;
  pid: number | null;
  scratchDir: string | null;
  profileDir?: string | null;
  cdpPort?: number | null;
  bottleName?: string | null;
  commandLine: string | null;
  state: DemoState;
}

interface DemoRow {
  program_slug: string;
  project_id: string;
  backend: string | null;
  container_name: string | null;
  pid: number | null;
  scratch_dir: string | null;
  profile_dir: string | null;
  cdp_port: number | null;
  bottle_name: string | null;
  command_line: string | null;
  state_json: string;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS demos (
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    backend TEXT,
    container_name TEXT,
    pid INTEGER,
    scratch_dir TEXT,
    profile_dir TEXT,
    cdp_port INTEGER,
    bottle_name TEXT,
    command_line TEXT,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (program_slug, project_id)
  );
`;

function ensureColumn(db: Database, column: string, definition: string): void {
  const info = db.query<{ name: string }, []>("PRAGMA table_info(demos)").all();
  if (!info.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE demos ADD COLUMN ${column} ${definition}`);
  }
}

function rowToRecord(row: DemoRow): DemoRecord {
  return {
    programSlug: row.program_slug,
    projectId: row.project_id,
    backend: (row.backend as RunnerBackend | null) ?? null,
    containerName: row.container_name,
    pid: row.pid,
    scratchDir: row.scratch_dir,
    profileDir: row.profile_dir ?? null,
    cdpPort: row.cdp_port ?? null,
    bottleName: row.bottle_name ?? null,
    commandLine: row.command_line,
    state: DemoStateSchema.parse(JSON.parse(row.state_json)),
  };
}

export interface DemoStore {
  get(programSlug: string, projectId: string): DemoRecord | null;
  list(programSlug?: string): DemoRecord[];
  upsert(record: DemoRecord): void;
  remove(programSlug: string, projectId: string): void;
  close(): void;
}

export class SqliteDemoStore implements DemoStore {
  readonly dbPath: string;
  private readonly db: Database;

  constructor(dbPath: string = getAuditsDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA_SQL);
    ensureColumn(this.db, "profile_dir", "TEXT");
    ensureColumn(this.db, "cdp_port", "INTEGER");
    ensureColumn(this.db, "bottle_name", "TEXT");
  }

  get(programSlug: string, projectId: string): DemoRecord | null {
    const row = this.db
      .query<DemoRow, [string, string]>(
        "SELECT * FROM demos WHERE program_slug = ? AND project_id = ? LIMIT 1",
      )
      .get(programSlug, projectId);
    return row ? rowToRecord(row) : null;
  }

  list(programSlug?: string): DemoRecord[] {
    if (programSlug) {
      return this.db
        .query<DemoRow, [string]>(
          "SELECT * FROM demos WHERE program_slug = ? ORDER BY updated_at DESC",
        )
        .all(programSlug)
        .map(rowToRecord);
    }
    return this.db
      .query<DemoRow, []>("SELECT * FROM demos ORDER BY updated_at DESC")
      .all()
      .map(rowToRecord);
  }

  upsert(record: DemoRecord): void {
    const validated = DemoStateSchema.parse(record.state);
    this.db
      .query(
        `INSERT INTO demos (
           program_slug,
           project_id,
           backend,
           container_name,
           pid,
           scratch_dir,
           profile_dir,
           cdp_port,
           bottle_name,
           command_line,
           state_json,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(program_slug, project_id) DO UPDATE SET
           backend = excluded.backend,
           container_name = excluded.container_name,
           pid = excluded.pid,
           scratch_dir = excluded.scratch_dir,
           profile_dir = excluded.profile_dir,
           cdp_port = excluded.cdp_port,
           bottle_name = excluded.bottle_name,
           command_line = excluded.command_line,
           state_json = excluded.state_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.programSlug,
        record.projectId,
        record.backend,
        record.containerName,
        record.pid,
        record.scratchDir,
        record.profileDir ?? null,
        record.cdpPort ?? null,
        record.bottleName ?? null,
        record.commandLine,
        JSON.stringify(validated),
      );
  }

  remove(programSlug: string, projectId: string): void {
    this.db
      .query("DELETE FROM demos WHERE program_slug = ? AND project_id = ?")
      .run(programSlug, projectId);
  }

  close(): void {
    this.db.close();
  }
}

export function createSqliteDemoStore(dbPath?: string): DemoStore {
  return new SqliteDemoStore(dbPath);
}
