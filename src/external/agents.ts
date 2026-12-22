import { RUN_COMMAND } from '../version.js';
import {
  type Platform,
  type Runner,
  commandFor,
  currentPlatform,
  findExecutable,
  runProcess,
} from './process.js';

/**
 * Built-in agent adapters (SPEC §3). Install methods and executables were
 * re-checked against the official documents on 2026-12-01 (SPEC §13).
 * Presets cannot add or change these.
 */
export type AgentId = 'claude' | 'antigravity' | 'codex' | 'pi';

export const AGENT_IDS: readonly AgentId[] = ['claude', 'antigravity', 'codex', 'pi'];

export type GuidanceFile = 'CLAUDE.md' | 'AGENTS.md';

/**
 * Automatic installs use npm only (a project constraint), with the vendor's
 * official npm package. `none` means there is no official npm package.
 */
export type InstallSpec =
  | {
      readonly kind: 'npm';
      readonly packageName: string;
      /** Extra npm flags the vendor documents for this package. */
      readonly npmFlags?: readonly string[];
    }
  | { readonly kind: 'none'; readonly reason: string };

/**
 * The vendor's official installer commands, exactly as documented. Never run
 * by the tool: offered for copying, then the user runs them after leaving the TUI.
 */
export interface ManualInstall {
  /** For bash/zsh on Linux and macOS. */
  readonly posix: string;
  /** For PowerShell on Windows. */
  readonly win32: string;
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly label: string;
  readonly guidanceFile: GuidanceFile;
  readonly executable: string;
  readonly versionArgs: readonly string[];
  readonly docsUrl: string;
  /** How to sign in; shown separately from installation. Nothing is checked or created. */
  readonly loginHint: string;
  readonly install: InstallSpec;
  readonly manual: ManualInstall;
}

export const AGENTS: Readonly<Record<AgentId, AgentAdapter>> = {
  claude: {
    id: 'claude',
    label: 'Claude',
    guidanceFile: 'CLAUDE.md',
    executable: 'claude',
    versionArgs: ['--version'],
    docsUrl: 'https://code.claude.com/docs/en/setup',
    loginHint:
      '`claude`를 실행해 브라우저로 로그인합니다. Pro·Max·Team·Enterprise 또는 Console 계정이 필요합니다.',
    install: { kind: 'npm', packageName: '@anthropic-ai/claude-code' },
    manual: {
      posix: 'curl -fsSL https://claude.ai/install.sh | bash',
      win32: 'irm https://claude.ai/install.ps1 | iex',
    },
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity(Gemini)',
    guidanceFile: 'AGENTS.md',
    executable: 'agy',
    versionArgs: ['--version'],
    docsUrl: 'https://antigravity.google/docs/getting-started',
    loginHint: '`agy`를 실행해 Google 계정 또는 Google Cloud 프로젝트로 로그인합니다.',
    install: {
      kind: 'none',
      reason: 'Antigravity CLI는 공식 npm 패키지가 없어 자동 설치할 수 없습니다.',
    },
    manual: {
      posix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      win32: 'irm https://antigravity.google/cli/install.ps1 | iex',
    },
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    guidanceFile: 'AGENTS.md',
    executable: 'codex',
    versionArgs: ['--version'],
    docsUrl: 'https://developers.openai.com/codex/cli/',
    loginHint: '`codex`를 실행해 "Sign in with ChatGPT"를 선택하거나 API 키를 설정합니다.',
    install: { kind: 'npm', packageName: '@openai/codex' },
    manual: {
      posix: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
      win32:
        'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
    },
  },
  pi: {
    id: 'pi',
    label: 'Pi',
    guidanceFile: 'AGENTS.md',
    executable: 'pi',
    versionArgs: ['--version'],
    docsUrl: 'https://github.com/earendil-works/pi/tree/main/packages/coding-agent',
    loginHint: 'Pi 안에서 `/login`을 실행해 구독 또는 API 키를 연결합니다.',
    install: {
      kind: 'npm',
      packageName: '@earendil-works/pi-coding-agent',
      npmFlags: ['--ignore-scripts'],
    },
    manual: {
      posix: 'curl -fsSL https://pi.dev/install.sh | sh',
      win32: 'powershell -c "irm https://pi.dev/install.ps1 | iex"',
    },
  },
};

const SUPPORTED_OS: readonly NodeJS.Platform[] = ['linux', 'darwin', 'win32'];

export function isSupportedOs(platform: Platform = currentPlatform): boolean {
  return SUPPORTED_OS.includes(platform.os);
}

/** What will be run, shown to the user before installing (SPEC §3). */
export interface InstallPlan {
  /** `npm` arguments; the program is the `npm` found on PATH. */
  readonly npmArgs: readonly string[];
  readonly display: string;
  readonly version: string;
  readonly scope: string;
}

export function installPlan(adapter: AgentAdapter): InstallPlan | undefined {
  if (adapter.install.kind !== 'npm') return undefined;
  const target = `${adapter.install.packageName}@latest`;
  const npmArgs = ['install', '--global', ...(adapter.install.npmFlags ?? []), target];
  return {
    npmArgs,
    display: `npm ${npmArgs.join(' ')}`,
    version: 'npm 레지스트리의 latest 버전',
    scope: 'npm 전역 설치 경로(npm prefix). sudo나 관리자 권한으로 실행하지 않습니다.',
  };
}

export type AgentStatus =
  'checking' | 'installed' | 'not-installed' | 'check-failed' | 'unsupported';

export const STATUS_LABELS: Readonly<Record<AgentStatus, string>> = {
  checking: '확인 중',
  installed: '설치됨',
  'not-installed': '미설치',
  'check-failed': '확인 실패',
  unsupported: '미지원 환경',
};

export type Detection =
  | { readonly id: AgentId; readonly status: 'checking' }
  | {
      readonly id: AgentId;
      readonly status: 'installed';
      readonly path: string;
      readonly version: string;
    }
  | { readonly id: AgentId; readonly status: 'not-installed' }
  | {
      readonly id: AgentId;
      readonly status: 'check-failed';
      readonly reason: string;
      readonly path?: string;
    }
  | { readonly id: AgentId; readonly status: 'unsupported'; readonly reason: string };

export interface DetectOptions {
  readonly platform?: Platform;
  readonly runner?: Runner;
  readonly timeoutMs?: number;
  /** A path the user typed after a failed check; used instead of searching PATH. */
  readonly executablePath?: string;
  readonly signal?: AbortSignal;
}

export const DEFAULT_DETECT_TIMEOUT_MS = 10_000;

const VERSION = /\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?/;

/**
 * Checks whether an agent is installed: finds the executable and runs its
 * version command within a time limit. Finding the file alone is not enough.
 */
export async function detectAgent(id: AgentId, options: DetectOptions = {}): Promise<Detection> {
  const adapter = AGENTS[id];
  const platform = options.platform ?? currentPlatform;
  if (!isSupportedOs(platform)) {
    return { id, status: 'unsupported', reason: `지원하지 않는 운영체제입니다: ${platform.os}` };
  }

  const path = await findExecutable(options.executablePath ?? adapter.executable, platform);
  if (path === undefined) {
    return options.executablePath === undefined
      ? { id, status: 'not-installed' }
      : {
          id,
          status: 'check-failed',
          reason: `실행 파일을 찾을 수 없습니다: ${options.executablePath}`,
        };
  }

  const command = commandFor(path, adapter.versionArgs, platform);
  if ('error' in command) return { id, status: 'check-failed', reason: command.error, path };

  const timeoutMs = options.timeoutMs ?? DEFAULT_DETECT_TIMEOUT_MS;
  const result = await (options.runner ?? runProcess)(command.file, command.args, {
    timeoutMs,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (result.timedOut) {
    return {
      id,
      status: 'check-failed',
      reason: `버전 확인이 ${String(timeoutMs / 1000)}초 안에 끝나지 않았습니다.`,
      path,
    };
  }
  if (result.code !== 0) {
    const detail = result.error ?? (result.stderr.trim() || `종료 코드 ${String(result.code)}`);
    return { id, status: 'check-failed', reason: `버전 확인 실패: ${detail}`, path };
  }
  const version = VERSION.exec(result.stdout)?.[0] ?? VERSION.exec(result.stderr)?.[0];
  if (version === undefined) {
    return {
      id,
      status: 'check-failed',
      reason: `버전을 읽을 수 없습니다: ${result.stdout.trim().slice(0, 200)}`,
      path,
    };
  }
  return { id, status: 'installed', path, version };
}

export type InstallResult =
  | { readonly outcome: 'installed'; readonly detection: Detection; readonly output: string }
  | {
      readonly outcome: 'failed';
      readonly reason: string;
      readonly detection?: Detection;
      readonly output: string;
    }
  | {
      /** No automatic install: offer the manual command (see manualInstall). */
      readonly outcome: 'manual';
      readonly reason: string;
      readonly manual: ManualCommand;
    };

export interface InstallOptions extends DetectOptions {
  /** Limit for npm itself. Defaults to 10 minutes. */
  readonly installTimeoutMs?: number;
}

function npmFailure(output: string, code: number | null): string {
  if (/EACCES|EPERM/.test(output)) {
    return 'npm 전역 설치 경로에 쓸 권한이 없습니다. sudo 대신 npm prefix를 사용자 경로로 설정하거나 Node 버전 관리자를 사용하세요.';
  }
  if (/E404|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN/.test(output)) {
    return 'npm 레지스트리에 연결하지 못했거나 패키지를 찾지 못했습니다.';
  }
  return `npm 설치가 실패했습니다 (종료 코드 ${String(code)}).`;
}

/**
 * Installs with `npm install --global <official package>@latest`, then
 * checks again. Success requires the re-check to report `installed`. Never
 * runs for an agent that is already installed, so existing agents are not
 * updated.
 */
export async function installAgent(
  id: AgentId,
  options: InstallOptions = {},
): Promise<InstallResult> {
  const adapter = AGENTS[id];
  const platform = options.platform ?? currentPlatform;
  const before = await detectAgent(id, options);
  if (before.status === 'installed') {
    return {
      outcome: 'failed',
      reason: '이미 설치되어 있어 설치하지 않습니다.',
      detection: before,
      output: '',
    };
  }
  if (before.status === 'unsupported') {
    return { outcome: 'failed', reason: before.reason, detection: before, output: '' };
  }
  if (adapter.install.kind === 'none') {
    return {
      outcome: 'manual',
      reason: adapter.install.reason,
      manual: manualInstall(adapter, platform),
    };
  }

  const plan = installPlan(adapter);
  const npm = await findExecutable('npm', platform);
  if (plan === undefined || npm === undefined) {
    return { outcome: 'failed', reason: 'npm을 찾을 수 없습니다.', output: '' };
  }
  const command = commandFor(npm, plan.npmArgs, platform);
  if ('error' in command) return { outcome: 'failed', reason: command.error, output: '' };

  const result = await (options.runner ?? runProcess)(command.file, command.args, {
    timeoutMs: options.installTimeoutMs ?? 10 * 60_000,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const output = `${result.stdout}${result.stderr}`;
  if (result.code !== 0) {
    const reason = result.timedOut
      ? '설치 시간이 초과되었습니다.'
      : options.signal?.aborted === true
        ? '설치를 취소했습니다.'
        : (result.error ?? npmFailure(output, result.code));
    return { outcome: 'failed', reason, output };
  }

  const after = await detectAgent(id, options);
  if (after.status !== 'installed') {
    return {
      outcome: 'failed',
      reason:
        '설치 명령은 끝났지만 설치를 확인하지 못했습니다. npm 전역 bin 경로가 PATH에 있는지 확인하세요.',
      detection: after,
      output,
    };
  }
  return { outcome: 'installed', detection: after, output };
}

export interface ManualCommand {
  readonly agent: AgentId;
  /** One line, ready to paste. */
  readonly command: string;
  readonly shell: 'PowerShell' | '터미널(bash·zsh)';
  readonly docsUrl: string;
}

/** The official installer command for this OS, for copying. */
export function manualInstall(
  adapter: AgentAdapter,
  platform: Platform = currentPlatform,
): ManualCommand {
  const windows = platform.os === 'win32';
  return {
    agent: adapter.id,
    command: windows ? adapter.manual.win32 : adapter.manual.posix,
    shell: windows ? 'PowerShell' : '터미널(bash·zsh)',
    docsUrl: adapter.docsUrl,
  };
}

/** How the user starts this tool again after installing by hand. */
export const RESTART_COMMAND = RUN_COMMAND;

/**
 * Text printed after the TUI exits for a manual install. The TUI exits
 * before any project change, so nothing needs undoing; on restart the agent
 * is detected again from scratch.
 */
export function manualInstallGuide(
  manual: ManualCommand,
  clipboard: 'copied' | 'requested' | 'failed',
): string {
  const adapter = AGENTS[manual.agent];
  const copied = {
    copied: '클립보드에 복사했습니다.',
    requested:
      '터미널에 클립보드 복사를 요청했습니다. 붙여넣기가 안 되면 아래 줄을 직접 복사하세요.',
    failed: '클립보드에 복사하지 못했습니다. 아래 줄을 직접 복사하세요.',
  }[clipboard];
  return [
    `${adapter.label} 수동 설치`,
    '',
    `1. ${manual.shell}에서 아래 명령을 실행하세요. ${copied}`,
    '',
    `   ${manual.command}`,
    '',
    `2. 설치가 끝나면 새 터미널에서 \`${adapter.executable} ${adapter.versionArgs.join(' ')}\`으로 확인하세요.`,
    `3. 프로젝트 폴더에서 다시 실행하세요: ${RESTART_COMMAND}`,
    '',
    `공식 안내: ${manual.docsUrl}`,
    '프로젝트 파일은 아직 변경되지 않았습니다.',
  ].join('\n');
}
