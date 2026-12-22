import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type PipeRunner,
  clipboardTools,
  copyToClipboard,
  osc52,
  pipeProcess,
} from '../src/external/clipboard.js';
import type { Platform } from '../src/external/process.js';

const dirs: string[] = [];
function bin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ahi 클립보드 '));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tool(dir: string, name: string, body = 'cat > /dev/null'): void {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

// These run fake POSIX clipboard tools; Windows only ever uses its own clip.exe.
const posix = process.platform !== 'win32';
const COMMAND = 'curl -fsSL https://claude.ai/install.sh | bash';

describe('clipboardTools', () => {
  it('picks the tool for each platform', () => {
    expect(clipboardTools({ os: 'darwin', env: {} })).toEqual([{ file: 'pbcopy', args: [] }]);
    expect(clipboardTools({ os: 'win32', env: {} })).toEqual([{ file: 'clip.exe', args: [] }]);
    expect(
      clipboardTools({ os: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' } }).map(
        (t) => t.file,
      ),
    ).toEqual(['wl-copy', 'xclip', 'xsel']);
    expect(clipboardTools({ os: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' } })).toEqual([
      { file: 'clip.exe', args: [] },
    ]);
    expect(clipboardTools({ os: 'linux', env: {} })).toEqual([]);
  });
});

describe('copyToClipboard', () => {
  it.runIf(posix)('uses the first tool that is installed and succeeds', async () => {
    const dir = bin();
    tool(dir, 'xclip');
    tool(dir, 'xsel');
    const calls: string[] = [];
    const pipe: PipeRunner = (file, args, input) => {
      calls.push(`${file} ${args.join(' ')} <- ${input}`);
      return Promise.resolve(!file.endsWith('xclip'));
    };
    const platform: Platform = { os: 'linux', env: { PATH: dir, DISPLAY: ':0' } };

    const result = await copyToClipboard(COMMAND, { platform, pipe });

    expect(result).toEqual({ status: 'copied', via: 'xsel' });
    expect(calls).toEqual([
      `${join(dir, 'xclip')} -selection clipboard <- ${COMMAND}`,
      `${join(dir, 'xsel')} --clipboard --input <- ${COMMAND}`,
    ]);
  });

  it('falls back to an OSC 52 request, or reports failure', async () => {
    const platform: Platform = { os: 'linux', env: { PATH: bin() } };
    const written: string[] = [];
    expect(
      await copyToClipboard(COMMAND, { platform, writeTerminal: (d) => written.push(d) }),
    ).toEqual({ status: 'requested', via: 'osc52' });
    expect(written).toEqual([osc52(COMMAND)]);
    expect(await copyToClipboard(COMMAND, { platform })).toEqual({ status: 'failed' });
  });

  it('encodes OSC 52 as base64 UTF-8', () => {
    expect(osc52('한')).toBe(`\u001b]52;c;${Buffer.from('한').toString('base64')}\u0007`);
  });
});

describe('pipeProcess', () => {
  it.runIf(posix)('delivers the text on stdin', async () => {
    const dir = bin();
    const out = join(dir, 'out.txt');
    tool(dir, 'copy', `cat > "${out}"`);
    expect(await pipeProcess(join(dir, 'copy'), [], COMMAND, 3000)).toBe(true);
    expect(readFileSync(out, 'utf8')).toBe(COMMAND);
  });

  it.runIf(posix)('does not hang on tools that leave a background process', async () => {
    const dir = bin();
    tool(dir, 'daemon', 'cat > /dev/null; (sleep 5 &) ; exit 0');
    const started = Date.now();
    expect(await pipeProcess(join(dir, 'daemon'), [], COMMAND, 3000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.runIf(posix)('reports failure and timeouts', async () => {
    const dir = bin();
    tool(dir, 'fail', 'exit 1');
    tool(dir, 'slow', 'sleep 5');
    expect(await pipeProcess(join(dir, 'fail'), [], COMMAND, 3000)).toBe(false);
    expect(await pipeProcess(join(dir, 'slow'), [], COMMAND, 200)).toBe(false);
    expect(await pipeProcess(join(dir, 'missing'), [], COMMAND, 3000)).toBe(false);
  });
});
