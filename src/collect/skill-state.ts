import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  REMOVABLE_NAME,
  type SkillInstallOptions,
  type SkillTrace,
  isForeign,
  modifiedSkills,
  otherSkillPaths,
  readSkillsLock,
  skillDirs,
  traceSkill,
  usedElsewhere,
} from '../external/skills.js';
import { checkNoSymlinks, isNotFound } from '../plan/paths.js';
import type { Installation } from './hook-state.js';
import type { LoadedPreset } from './preset/repository.js';

/**
 * The skills of an initialized project (instruction 0020). `harness.lock.json`
 * says which entries this tool manages; the skill folders and the skills CLI's
 * own lock say what is really there. Read-only.
 */
export interface SkillPart {
  readonly name: string;
  /** `foreign`: the same name from elsewhere, so the user's; never overwritten or removed. */
  readonly status: 'ok' | 'modified' | 'missing' | 'foreign';
}

export interface ManagedSkill {
  readonly id: string;
  readonly source: string;
  /** Unknown when the skills CLI asked for them and this checkout has no history of it. */
  readonly names: readonly string[] | undefined;
  /** Listed in the harness settings. */
  readonly listed: boolean;
  readonly parts: readonly SkillPart[];
  /** Why it cannot be installed or removed. */
  readonly noInstall?: string;
  readonly noRemove?: string;
}

export interface SkillState extends Installation {
  readonly skills: readonly ManagedSkill[];
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNames = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === 'string');

/** Names this checkout installed per entry and has not removed since. */
async function recordedNames(root: string): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  let text = '';
  try {
    text = await readFile(join(root, '.harness/history.jsonl'), 'utf8');
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  for (const line of text.split('\n')) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // An empty or cut-off line records nothing.
    }
    if (!isObject(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string')
      continue;
    const names = found.get(entry.id) ?? new Set<string>();
    if (entry.kind === 'skill' && entry.scope === 'project') names.add(entry.name);
    if (entry.kind === 'skill-removed') names.delete(entry.name);
    found.set(entry.id, names);
  }
  return found;
}

/** A hash of names and contents below `path`, to compare two copies of one skill. */
async function treeHash(path: string): Promise<string> {
  const hash = createHash('sha256');
  const walk = async (current: string, relative: string): Promise<void> => {
    const info = await lstat(current);
    if (info.isDirectory()) {
      for (const name of (await readdir(current)).sort()) {
        await walk(join(current, name), `${relative}/${name}`);
      }
      return;
    }
    hash.update(JSON.stringify(relative));
    hash.update(info.isSymbolicLink() ? await readlink(current) : await readFile(current));
  };
  await walk(path, '');
  return hash.digest('hex');
}

async function copiesDiffer(root: string, paths: readonly string[]): Promise<boolean> {
  const hashes = new Set<string>();
  for (const path of paths) {
    if ((await lstat(join(root, path))).isSymbolicLink()) continue;
    hashes.add(await treeHash(join(root, path)));
  }
  return hashes.size > 1;
}

/** Reads the managed skills and, with the preset, the ones that can be added. */
export async function readSkillState(
  root: string,
  installation: Installation,
  preset: LoadedPreset | undefined,
  options: Omit<SkillInstallOptions, 'root'> = {},
): Promise<SkillState | { readonly error: string }> {
  const { agents, lock } = installation;
  const own = skillDirs(agents);
  const cliLock = await readSkillsLock(root);
  const history = await recordedNames(root);
  const offered = preset?.manifest.skills ?? [];
  const locked = (Array.isArray(lock.skills) ? (lock.skills as unknown[]) : []).flatMap((entry) => {
    if (!isObject(entry)) return [];
    const { id, source, names } = entry;
    if (typeof id !== 'string' || typeof source !== 'string') return [];
    // Projects set up before 0.4.0 have no names in the lock.
    const offer = offered.find((skill) => skill.id === id && skill.source === source);
    const recorded = [...(history.get(id) ?? [])];
    const known = isNames(names) ? names : (offer?.names ?? recorded);
    return [{ id, source, names: known.length === 0 ? undefined : known, listed: true }];
  });
  const rows = [
    ...locked,
    ...offered
      .filter((skill) => !locked.some((item) => item.id === skill.id))
      .map(({ id, source, names }) => ({ id, source, names, listed: false })),
  ];

  const traces = new Map<string, SkillTrace>();
  const trace = async (name: string, source: string) => {
    const key = JSON.stringify([name, source]);
    const found = traces.get(key) ?? (await traceSkill(root, agents, name, source, cliLock));
    traces.set(key, found);
    return found;
  };
  for (const row of rows) for (const name of row.names ?? []) await trace(name, row.source);

  // The CLI is only asked when something it installed is there.
  let modified: ReadonlySet<string> = new Set();
  if ([...traces.values()].some((item) => item.sameSource && item.paths.length > 0)) {
    const listed = await modifiedSkills({ ...options, root });
    if ('error' in listed) return listed;
    modified = listed;
  }

  const skills: ManagedSkill[] = [];
  for (const row of rows) {
    const parts: SkillPart[] = [];
    const users: string[] = [];
    let linked: string | undefined;
    for (const name of row.names ?? []) {
      const found = await trace(name, row.source);
      let status: SkillPart['status'] = 'ok';
      if (isForeign(found)) status = 'foreign';
      else if (found.paths.length === 0) status = 'missing';
      else if (modified.has(name) || (await copiesDiffer(root, found.paths))) status = 'modified';
      parts.push({ name, status });
      if (status !== 'ok' && status !== 'modified') continue;
      users.push(...(await otherSkillPaths(root, agents, name)));
      for (const dir of own) {
        const check = await checkNoSymlinks(root, dir);
        if (!check.ok) linked = check.reason;
      }
    }
    const taken = parts.filter((part) => part.status === 'foreign').map((part) => part.name);
    const edited = parts.filter((part) => part.status === 'modified').map((part) => part.name);
    const unsafe = parts.find((part) => !REMOVABLE_NAME.test(part.name));
    const noInstall =
      taken.length > 0
        ? `같은 이름의 다른 skill이 있어 덮어쓰지 않습니다: ${taken.join(', ')}`
        : edited.length > 0
          ? `내용이 바뀐 skill이 있어 덮어쓰지 않습니다: ${edited.join(', ')}`
          : undefined;
    const noRemove =
      row.names === undefined
        ? '설치한 skill 이름을 이 환경에서 알 수 없습니다. npx skills remove로 직접 제거하세요.'
        : unsafe !== undefined
          ? `이름을 정확히 지정할 수 없어 제거하지 않습니다: ${unsafe.name}`
          : users.length > 0
            ? usedElsewhere(users)
            : linked;
    skills.push({
      ...row,
      parts,
      ...(noInstall === undefined ? {} : { noInstall }),
      ...(noRemove === undefined ? {} : { noRemove }),
    });
  }
  return { ...installation, skills };
}
