import { DatabaseSync } from 'node:sqlite';

/**
 * Placeholder schema for the optional `instructions/agents.db` (SPEC §6).
 * A simple backlog until the shared DB creation script replaces it. The
 * version lives in `PRAGMA user_version`.
 */
export const DATABASE_SCHEMA_VERSION = 1;

export const DATABASE_SCHEMA = `CREATE TABLE backlog (
  seq INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
);
PRAGMA user_version = ${String(DATABASE_SCHEMA_VERSION)};`;

/** Status values the guidance documents describe; the schema does not enforce them. */
export const BACKLOG_STATUSES = ['pending', 'in_progress', 'completed'] as const;

const BACKLOG_COLUMNS = ['seq', 'title', 'content', 'status'];

export type DatabaseCheck =
  { readonly compatible: true } | { readonly compatible: false; readonly reason: string };

/** Opens an existing database read-only and checks that it has this schema. Never writes. */
export function inspectDatabase(absolute: string): DatabaseCheck {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(absolute, { readOnly: true });
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version !== DATABASE_SCHEMA_VERSION) {
      return {
        compatible: false,
        reason: `지원하지 않는 DB 스키마 버전입니다: ${String(version)} (필요: ${String(DATABASE_SCHEMA_VERSION)})`,
      };
    }
    const columns = db
      .prepare("SELECT name FROM pragma_table_info('backlog')")
      .all()
      .map((row) => row.name);
    const missing = BACKLOG_COLUMNS.filter((column) => !columns.includes(column));
    if (missing.length > 0) {
      return {
        compatible: false,
        reason: `backlog 테이블에 필요한 열이 없습니다: ${missing.join(', ')}`,
      };
    }
    return { compatible: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { compatible: false, reason: `DB를 읽을 수 없습니다: ${detail}` };
  } finally {
    db?.close();
  }
}
