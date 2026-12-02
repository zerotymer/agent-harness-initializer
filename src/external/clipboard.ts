import { spawn } from 'node:child_process';
import { type Platform, currentPlatform, findExecutable } from './process.js';

/**
 * Starts `file args`, writes `input` to its stdin and resolves with whether
 * it exited 0. Output is not captured: clipboard tools such as xclip and
 * wl-copy stay in the background holding the selection, so waiting for
 * their output streams to close would hang.
 */
export type PipeRunner = (
  file: string,
  args: readonly string[],
  input: string,
  timeoutMs: number,
) => Promise<boolean>;

export const pipeProcess: PipeRunner = (file, args, input, timeoutMs) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, timeoutMs);
    child.on('error', () => {
      finish(false);
    });
    child.on('exit', (code) => {
      finish(code === 0);
    });
    child.stdin.on('error', () => {
      finish(false);
    });
    child.stdin.end(input);
  });

/** Clipboard programs to try for this platform, in order. Arguments are fixed. */
export function clipboardTools(platform: Platform): { file: string; args: string[] }[] {
  switch (platform.os) {
    case 'darwin':
      return [{ file: 'pbcopy', args: [] }];
    case 'win32':
      return [{ file: 'clip.exe', args: [] }];
    default: {
      const tools: { file: string; args: string[] }[] = [];
      if (platform.env.WAYLAND_DISPLAY !== undefined) tools.push({ file: 'wl-copy', args: [] });
      if (platform.env.DISPLAY !== undefined) {
        tools.push({ file: 'xclip', args: ['-selection', 'clipboard'] });
        tools.push({ file: 'xsel', args: ['--clipboard', '--input'] });
      }
      // WSL can reach the Windows clipboard.
      if (platform.env.WSL_DISTRO_NAME !== undefined) tools.push({ file: 'clip.exe', args: [] });
      return tools;
    }
  }
}

/**
 * OSC 52 asks the terminal itself to set the clipboard. Works over SSH in
 * terminals that allow it; there is no way to confirm it worked.
 */
export function osc52(text: string): string {
  return `\u001b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`;
}

export type ClipboardResult =
  | { readonly status: 'copied'; readonly via: string }
  | { readonly status: 'requested'; readonly via: 'osc52' }
  | { readonly status: 'failed' };

export interface ClipboardOptions {
  readonly platform?: Platform;
  readonly pipe?: PipeRunner;
  /** Terminal output for the OSC 52 fallback; omitted means no fallback. */
  readonly writeTerminal?: (data: string) => void;
  readonly timeoutMs?: number;
}

/** Copies text with the OS clipboard tool, falling back to an OSC 52 request. */
export async function copyToClipboard(
  text: string,
  options: ClipboardOptions = {},
): Promise<ClipboardResult> {
  const platform = options.platform ?? currentPlatform;
  const pipe = options.pipe ?? pipeProcess;
  for (const tool of clipboardTools(platform)) {
    const path = await findExecutable(tool.file, platform);
    if (path === undefined) continue;
    if (await pipe(path, tool.args, text, options.timeoutMs ?? 3000)) {
      return { status: 'copied', via: tool.file };
    }
  }
  if (options.writeTerminal !== undefined) {
    options.writeTerminal(osc52(text));
    return { status: 'requested', via: 'osc52' };
  }
  return { status: 'failed' };
}
