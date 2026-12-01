import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import { DATABASE_SCHEMA, DATABASE_SCHEMA_VERSION, inspectDatabase } from '../src/plan/database.js';
import { planChanges } from '../src/plan/plan.js';
import { DEFAULT_PATHS, structureSpecs } from '../src/plan/structure.js';

const dirs: string[] = [];

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'ahi 데이터 '));
  dirs.push(root);
  mkdirSync(join(root, 'instructions'));
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const dbPath = (root: string) => join(root, 'instructions/agents.db');

async function plan(root: string, database: boolean) {
  return planChanges(root, await structureSpecs(root, DEFAULT_PATHS, { database }));
}

const databaseChange = (changes: Awaited<ReturnType<typeof plan>>['changes']) =>
  changes.find((change) => change.spec.kind === 'database');

describe('optional database', () => {
  it('creates nothing when not selected', async () => {
    const root = project();
    const result = await applyPlan(await plan(root, false));
    expect(result.complete).toBe(true);
    expect(existsSync(dbPath(root))).toBe(false);
  });

  it('creates an empty backlog database when selected', async () => {
    const root = project();
    const planned = await plan(root, true);
    expect(databaseChange(planned.changes)?.action).toBe('create');
    expect(existsSync(dbPath(root))).toBe(false);

    const result = await applyPlan(planned);
    expect(result.complete).toBe(true);

    const db = new DatabaseSync(dbPath(root), { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(DATABASE_SCHEMA_VERSION);
      const columns = db
        .prepare("SELECT name FROM pragma_table_info('backlog')")
        .all()
        .map((row) => row.name);
      expect(columns).toEqual(['seq', 'title', 'content', 'status']);
      expect(db.prepare('SELECT count(*) AS n FROM backlog').get()?.n).toBe(0);
    } finally {
      db.close();
    }
    expect(inspectDatabase(dbPath(root))).toEqual({ compatible: true });
  });

  it('keeps an existing compatible database and its data', async () => {
    const root = project();
    const db = new DatabaseSync(dbPath(root));
    db.exec(DATABASE_SCHEMA);
    db.prepare('INSERT INTO backlog (title, content, status) VALUES (?, ?, ?)').run(
      '할 일',
      '내용',
      'completed',
    );
    db.close();
    const before = readFileSync(dbPath(root));

    const planned = await plan(root, true);
    expect(databaseChange(planned.changes)?.action).toBe('skip');
    const result = await applyPlan(planned);

    expect(result.complete).toBe(true);
    expect(readFileSync(dbPath(root)).equals(before)).toBe(true);
  });

  it.each([
    [
      'another schema version',
      (path: string) => {
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE backlog (seq INTEGER); PRAGMA user_version = 7;');
        db.close();
      },
    ],
    [
      'missing columns',
      (path: string) => {
        const db = new DatabaseSync(path);
        db.exec('CREATE TABLE backlog (seq INTEGER); PRAGMA user_version = 1;');
        db.close();
      },
    ],
    [
      'not a database',
      (path: string) => {
        writeFileSync(path, 'plain text, not SQLite');
      },
    ],
  ])('leaves an incompatible database untouched (%s)', async (_name, make) => {
    const root = project();
    make(dbPath(root));
    const before = readFileSync(dbPath(root));

    const planned = await plan(root, true);
    const change = databaseChange(planned.changes);
    expect(change).toMatchObject({ action: 'conflict', overwritable: false });
    expect(change?.reason).toBeTruthy();

    // The user can only skip it; the rest of the structure still applies.
    const result = await applyPlan({
      ...planned,
      changes: planned.changes.map((c) =>
        c.spec.kind === 'database' ? { ...c, resolution: 'skip' as const } : c,
      ),
    });
    expect(result.complete).toBe(true);
    expect(readFileSync(dbPath(root)).equals(before)).toBe(true);
  });

  it('tells agents how to recreate the database', async () => {
    const root = project();
    await applyPlan(await plan(root, true));
    const readme = readFileSync(join(root, 'instructions/README.md'), 'utf8');
    expect(readme).toContain('CREATE TABLE backlog');
    expect(readme).toContain('`completed`');
  });
});
