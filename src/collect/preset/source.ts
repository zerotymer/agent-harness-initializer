import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Where presets come from (BUNDLE_SPEC §6). Remote sources are fetched with
 * the git CLI into a temporary directory without running anything from the
 * repository: no hooks, submodules, LFS or symlinks.
 */
export type PresetSource =
  | { readonly kind: 'builtin' }
  | { readonly kind: 'local'; readonly dir: string }
  | { readonly kind: 'git'; readonly url: string; readonly ref?: string };

export interface FetchLimits {
  /** Per git command. */
  readonly timeoutMs: number;
  readonly maxFiles: number;
  readonly maxBytes: number;
}

/** Defaults for remote fetches (BUNDLE_SPEC §6 asks the implementation to state them). */
export const DEFAULT_FETCH_LIMITS: FetchLimits = {
  timeoutMs: 60_000,
  maxFiles: 2_000,
  maxBytes: 20 * 1024 * 1024,
};

export interface FetchedRepository {
  readonly dir: string;
  readonly commit: string;
  /** Removes the temporary checkout. */
  readonly cleanup: () => Promise<void>;
}

export class PresetSourceError extends Error {}

export interface FetchOptions {
  readonly limits?: Partial<FetchLimits>;
  /** Tests only: also accept file:// URLs so no network is needed. */
  readonly allowFileUrls?: boolean;
}

/** Rejects anything but plain HTTPS URLs; credentials must never end up in shared files. */
export function checkRemoteUrl(url: string, allowFileUrls = false): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `URL 형식이 아닙니다: ${url}`;
  }
  const allowed = parsed.protocol === 'https:' || (allowFileUrls && parsed.protocol === 'file:');
  if (!allowed) return `HTTPS Git 저장소 URL만 사용할 수 있습니다: ${url}`;
  if (parsed.username !== '' || parsed.password !== '') {
    return 'URL에 사용자 이름이나 토큰을 넣을 수 없습니다.';
  }
  if (parsed.search !== '' || parsed.hash !== '') return 'URL에 ?나 #를 쓸 수 없습니다.';
  return undefined;
}

interface GitResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function gitConfig(hooksDir: string, allowFileUrls: boolean): string[] {
  const settings = [
    'protocol.allow=never',
    'protocol.https.allow=always',
    ...(allowFileUrls ? ['protocol.file.allow=always'] : []),
    `core.hooksPath=${hooksDir}`,
    'core.symlinks=false',
    // Files must be the committed bytes on every OS: the lock records their hashes.
    'core.autocrlf=false',
    'core.eol=lf',
    'core.fsmonitor=false',
    'submodule.recurse=false',
    'filter.lfs.smudge=',
    'filter.lfs.process=',
    'filter.lfs.required=false',
    'advice.detachedHead=false',
  ];
  return settings.flatMap((setting) => ['-c', setting]);
}

function runGit(
  args: readonly string[],
  options: { cwd?: string; timeoutMs: number },
): Promise<GitResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd: options.cwd,
        env,
        encoding: 'utf8',
        timeout: options.timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) resolve({ code: 0, stdout, stderr });
        else if (typeof error.code === 'number') resolve({ code: error.code, stdout, stderr });
        else resolve({ code: null, stdout, stderr: stderr || error.message });
      },
    );
  });
}

const COMMIT = /^[0-9a-f]{40}$/;

/** Resolves a branch, tag or commit to a commit ID. Without ref, the default branch. */
async function resolveCommit(
  url: string,
  ref: string | undefined,
  config: string[],
  timeoutMs: number,
): Promise<string> {
  if (ref !== undefined && COMMIT.test(ref)) return ref;
  if (ref !== undefined && (ref.startsWith('-') || /\s/.test(ref))) {
    throw new PresetSourceError(`잘못된 ref입니다: ${ref}`);
  }
  const patterns =
    ref === undefined ? ['HEAD'] : [`refs/heads/${ref}`, `refs/tags/${ref}`, `refs/tags/${ref}^{}`];
  const result = await runGit([...config, 'ls-remote', '--', url, ...patterns], { timeoutMs });
  if (result.code !== 0) {
    throw new PresetSourceError(`저장소에 접근하지 못했습니다: ${result.stderr.trim()}`);
  }
  const refs = new Map(
    result.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [commit = '', name = ''] = line.split('\t');
        return [name, commit] as const;
      }),
  );
  const found =
    ref === undefined
      ? refs.get('HEAD')
      : (refs.get(`refs/tags/${ref}^{}`) ??
        refs.get(`refs/tags/${ref}`) ??
        refs.get(`refs/heads/${ref}`));
  if (found === undefined || !COMMIT.test(found)) {
    throw new PresetSourceError(`ref를 찾을 수 없습니다: ${ref ?? 'HEAD'}`);
  }
  return found;
}

async function measure(dir: string, limits: FetchLimits): Promise<void> {
  let files = 0;
  let bytes = 0;
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (current === dir && entry.name === '.git') continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      files += 1;
      bytes += (await lstat(path)).size;
      if (files > limits.maxFiles) {
        throw new PresetSourceError(`파일이 너무 많습니다 (최대 ${String(limits.maxFiles)}개).`);
      }
      if (bytes > limits.maxBytes) {
        throw new PresetSourceError(
          `저장소가 너무 큽니다 (최대 ${String(Math.round(limits.maxBytes / 1024 / 1024))}MB).`,
        );
      }
    }
  };
  await walk(dir);
}

/**
 * Fetches one commit of a remote repository into a temporary directory:
 * shallow, no tags, no submodules, LFS pointers left as they are, symlinks
 * checked out as plain files, and an empty hooks directory.
 */
export async function fetchGitRepository(
  url: string,
  ref: string | undefined,
  options: FetchOptions = {},
): Promise<FetchedRepository> {
  const urlError = checkRemoteUrl(url, options.allowFileUrls);
  if (urlError !== undefined) throw new PresetSourceError(urlError);
  const limits = { ...DEFAULT_FETCH_LIMITS, ...options.limits };

  const base = await mkdtemp(join(tmpdir(), 'ahi-preset-'));
  const cleanup = () => rm(base, { recursive: true, force: true });
  try {
    const hooks = join(base, 'no-hooks');
    const dir = join(base, 'repo');
    await mkdir(hooks);
    const config = gitConfig(hooks, options.allowFileUrls === true);
    const commit = await resolveCommit(url, ref, config, limits.timeoutMs);

    const steps: string[][] = [
      ['init', '--quiet', '--template=', dir],
      [
        ...config,
        '-C',
        dir,
        'fetch',
        '--quiet',
        '--depth=1',
        '--no-tags',
        '--no-recurse-submodules',
        '--',
        url,
        commit,
      ],
      [...config, '-C', dir, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'],
    ];
    for (const args of steps) {
      const result = await runGit(args, { timeoutMs: limits.timeoutMs });
      if (result.code !== 0) {
        const reason = result.code === null ? '시간 초과 또는 실행 실패' : result.stderr.trim();
        throw new PresetSourceError(`저장소를 가져오지 못했습니다: ${reason}`);
      }
    }
    const head = await runGit(['-C', dir, 'rev-parse', 'HEAD'], { timeoutMs: limits.timeoutMs });
    if (head.stdout.trim() !== commit) {
      throw new PresetSourceError('가져온 commit이 요청한 commit과 다릅니다.');
    }
    await measure(dir, limits);
    return { dir, commit, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
