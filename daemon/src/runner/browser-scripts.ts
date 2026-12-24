import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getAuditsDbPath } from "../config/paths";

export const browserScriptSchema = z.object({
  id: z.string().min(1),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  matchUrl: z.string().min(1).optional(),
  code: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type BrowserScript = z.infer<typeof browserScriptSchema>;

interface BrowserScriptRow {
  id: string;
  program_slug: string;
  project_id: string;
  name: string;
  description: string;
  match_url: string | null;
  code: string;
  created_at: string;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS browser_scripts (
    id TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    match_url TEXT,
    code TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_browser_scripts_project
    ON browser_scripts (program_slug, project_id, created_at ASC);
`;

function rowToScript(row: BrowserScriptRow): BrowserScript {
  return browserScriptSchema.parse({
    id: row.id,
    programSlug: row.program_slug,
    projectId: row.project_id,
    name: row.name,
    description: row.description,
    ...(row.match_url ? { matchUrl: row.match_url } : {}),
    code: row.code,
    createdAt: row.created_at,
  });
}

export interface BrowserScriptStore {
  list(programSlug: string, projectId: string): BrowserScript[];
  save(script: BrowserScript): void;
  remove(id: string): boolean;
  clearProject(programSlug: string, projectId: string): number;
  close(): void;
}

export class SqliteBrowserScriptStore implements BrowserScriptStore {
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
  }

  list(programSlug: string, projectId: string): BrowserScript[] {
    return this.db
      .query<BrowserScriptRow, [string, string]>(
        `SELECT * FROM browser_scripts
         WHERE program_slug = ? AND project_id = ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(programSlug, projectId)
      .map(rowToScript);
  }

  save(script: BrowserScript): void {
    const validated = browserScriptSchema.parse(script);
    this.db
      .query(
        `INSERT INTO browser_scripts (
           id, program_slug, project_id, name, description, match_url, code, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           match_url = excluded.match_url,
           code = excluded.code,
           created_at = excluded.created_at`,
      )
      .run(
        validated.id,
        validated.programSlug,
        validated.projectId,
        validated.name,
        validated.description,
        validated.matchUrl ?? null,
        validated.code,
        validated.createdAt,
      );
  }

  remove(id: string): boolean {
    const res = this.db.query("DELETE FROM browser_scripts WHERE id = ?").run(id);
    return res.changes > 0;
  }

  clearProject(programSlug: string, projectId: string): number {
    const res = this.db
      .query("DELETE FROM browser_scripts WHERE program_slug = ? AND project_id = ?")
      .run(programSlug, projectId);
    return res.changes;
  }

  close(): void {
    this.db.close();
  }
}

export function createSqliteBrowserScriptStore(dbPath?: string): BrowserScriptStore {
  return new SqliteBrowserScriptStore(dbPath);
}
