import { execFile, spawn } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, join } from 'node:path';

export interface RunOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly cwd?: string;
  /** Replaces the environment; defaults to this process's. */
  readonly env?: NodeJS.ProcessEnv;
}

export interface RunResult {
  /** Exit code, or null when the process was killed (timeout, abort) or could not start. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** Set when the process could not be started at all. */
  readonly error?: string;
}

/** Runs a program with an argument array. Never goes through a shell. Injected in tests. */
export type Runner = (
  file: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>;

export const runProcess: Runner = (file, args, options = {}) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 0,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.env === undefined ? {} : { env: options.env }),
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr, timedOut: false });
          return;
        }
        const timedOut = error.killed === true && options.signal?.aborted !== true;
        if (typeof error.code === 'number') {
          resolve({ code: error.code, stdout, stderr, timedOut });
        } else {
          resolve({ code: null, stdout, stderr, timedOut, error: error.message });
        }
      },
    );
  });

export interface InteractiveResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** Set when the process could not be started. */
  readonly error?: string;
}

/**
 * Runs a program attached to this terminal (stdin, stdout and stderr
 * inherited) for CLIs that ask questions. The caller must release the
 * terminal first so a nested TUI does not steal input. Injected in tests.
 */
export type InteractiveRunner = (
  file: string,
  args: readonly string[],
  options?: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv },
) => Promise<InteractiveResult>;

export const runInteractive: InteractiveRunner = (file, args, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(file, args, {
      stdio: 'inherit',
      windowsHide: false,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    child.once('error', (error) => {
      resolve({ code: null, signal: null, error: error.message });
    });
    child.once('exit', (code, signal) => {
      resolve({ code, signal });
    });
  });

export interface Platform {
  readonly os: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
}

export const currentPlatform: Platform = { os: process.platform, env: process.env };

function pathEntries(platform: Platform): string[] {
  const value = platform.env.PATH ?? platform.env.Path ?? '';
  return value.split(platform.os === 'win32' ? ';' : delimiter).filter((entry) => entry !== '');
}

/** Windows extensions tried for a bare command name, in PATHEXT order. */
function windowsExtensions(platform: Platform): string[] {
  const value = platform.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD';
  return value
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext !== '');
}

async function isExecutableFile(path: string, platform: Platform): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    if (platform.os !== 'win32') await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds a command on PATH the way the OS would, including Windows PATHEXT
 * extensions. Returns the absolute path or undefined.
 */
export async function findExecutable(
  name: string,
  platform: Platform = currentPlatform,
): Promise<string | undefined> {
  const candidates = (dir: string) =>
    platform.os === 'win32' && extname(name) === ''
      ? windowsExtensions(platform).map((ext) => join(dir, `${name}${ext}`))
      : [join(dir, name)];

  if (isAbsolute(name)) {
    for (const candidate of candidates('')) {
      if (await isExecutableFile(candidate, platform)) return candidate;
    }
    return undefined;
  }
  for (const dir of pathEntries(platform)) {
    for (const candidate of candidates(dir)) {
      if (await isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/**
 * Windows batch files cannot be started without cmd.exe (Node refuses them
 * since CVE-2024-27980). Returns how to run `path args` safely, or an error
 * when the path holds characters cmd.exe would interpret.
 */
export function commandFor(
  path: string,
  args: readonly string[],
  platform: Platform = currentPlatform,
): { file: string; args: string[] } | { error: string } {
  const ext = extname(path).toLowerCase();
  if (platform.os !== 'win32' || (ext !== '.cmd' && ext !== '.bat')) {
    return { file: path, args: [...args] };
  }
  const unsafe = /["%^&|<>!\r\n]/;
  if ([path, ...args].some((part) => unsafe.test(part))) {
    return { error: `cmd.exe로 안전하게 실행할 수 없는 경로입니다: ${path}` };
  }
  // `call` first: when the text after /c starts with a quote, cmd.exe strips the outer
  // quotes, which breaks a path with spaces followed by an argument with spaces.
  return { file: platform.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', 'call', path, ...args] };
}
