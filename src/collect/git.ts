import { execFile } from 'node:child_process';
import { DATABASE_FILE, HARNESS_DIR, type PathSelection } from '../plan/structure.js';

/**
 * Read-only Git checks for the generated structure (SPEC §4). Never changes
 * the index or any file: tracked files that should be excluded are reported,
 * not untracked.
 */
export type GitReport =
  | { readonly status: 'unavailable'; readonly reason: string }
  | { readonly status: 'no-repo' }
  | {
      readonly status: 'checked';
      /** Paths meant to be shared but ignored by a rule (another file, parent rule, info/exclude). */
      readonly ignoredShared: readonly IgnoredPath[];
      /** Paths meant to be excluded that no rule ignores. */
      readonly notExcluded: readonly string[];
      /** Already tracked files inside excluded paths; ignore rules do not untrack them. */
      readonly trackedExcluded: readonly string[];
    };

export interface IgnoredPath {
  readonly path: string;
  /** `file:line:pattern` of the rule that ignores it; `file` is relative to the repository root. */
  readonly rule: string;
}

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function git(root: string, args: readonly string[], input?: string): Promise<Run> {
  const env = { ...process.env };
  // Make sure the target project, not an outer environment, decides the repository.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr });
        } else if (typeof error.code === 'number') {
          resolve({ code: error.code, stdout, stderr });
        } else {
          // The command could not start (for example git is not installed).
          reject(new Error(error.message, { cause: error }));
        }
      },
    );
    child.stdin?.on('error', () => {
      // A failing command reports through its exit code; ignore broken pipes.
    });
    child.stdin?.end(input ?? '');
  });
}

/** Sample paths for what must stay shareable and what must stay out of Git. */
export function expectedPolicy(selection: PathSelection): {
  shared: string[];
  excluded: string[];
} {
  const ins = selection.instructions;
  const shared = [
    `${ins}/README.md`,
    `${ins}/completed.log`,
    `${ins}/.completed/.gitkeep`,
    `${ins}/.completed/00000000-0000-4000-8000-000000000000.md`,
    'harness.json',
    'harness.lock.json',
  ];
  if (selection.references !== undefined) shared.push(`${selection.references}/.gitkeep`);
  if (selection.scripts !== undefined) shared.push(`${selection.scripts}/.gitkeep`);
  const excluded = [
    `${ins}/0000_TITLE.md`,
    `${ins}/${DATABASE_FILE}`,
    `${ins}/${DATABASE_FILE}-wal`,
    `${ins}/${DATABASE_FILE}-shm`,
    `${HARNESS_DIR}/plan.json`,
  ];
  if (selection.output !== undefined) excluded.push(`${selection.output}/result.txt`);
  return { shared, excluded };
}

/** `git check-ignore -v -n -z` output: source, line, pattern, path per record. */
function parseCheckIgnore(stdout: string): Map<string, string | undefined> {
  const fields = stdout.split('\0');
  const result = new Map<string, string | undefined>();
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [source = '', line = '', pattern = '', path = ''] = fields.slice(i, i + 4);
    // A negated pattern matching means the path is not ignored.
    const ignored = pattern !== '' && !pattern.startsWith('!');
    result.set(path, ignored ? `${source}:${line}:${pattern}` : undefined);
  }
  return result;
}

/**
 * Checks the generated rules against the real repository. Call after the
 * `.gitignore` block is applied. Paths do not need to exist.
 */
export async function inspectGit(root: string, selection: PathSelection): Promise<GitReport> {
  let inside: Run;
  try {
    inside = await git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return { status: 'no-repo' };

  const { shared, excluded } = expectedPolicy(selection);
  const check = await git(
    root,
    ['check-ignore', '--verbose', '--non-matching', '--no-index', '--stdin', '-z'],
    [...shared, ...excluded].map((path) => `${path}\0`).join(''),
  );
  if (check.code !== 0 && check.code !== 1) {
    return { status: 'unavailable', reason: check.stderr.trim() };
  }
  const matches = parseCheckIgnore(check.stdout);

  const ignoredShared: IgnoredPath[] = [];
  for (const path of shared) {
    const rule = matches.get(path);
    if (rule !== undefined) ignoredShared.push({ path, rule });
  }
  const notExcluded = excluded.filter((path) => matches.get(path) === undefined);

  const excludedRoots = [selection.instructions, HARNESS_DIR];
  if (selection.output !== undefined) excludedRoots.push(selection.output);
  const tracked = await git(root, [
    // check-ignore takes plain paths; ls-files takes pathspecs, so keep them literal.
    '--literal-pathspecs',
    'ls-files',
    '-z',
    '--cached',
    '--ignored',
    '--exclude-standard',
    '--',
    ...excludedRoots,
  ]);
  if (tracked.code !== 0) return { status: 'unavailable', reason: tracked.stderr.trim() };
  const trackedExcluded = tracked.stdout.split('\0').filter((path) => path !== '');

  return { status: 'checked', ignoredShared, notExcluded, trackedExcluded };
}
