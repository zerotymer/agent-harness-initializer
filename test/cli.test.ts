import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RUN_COMMAND } from '../src/version.js';

const cli = resolve('dist/cli.js');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('cli in a non-interactive terminal', () => {
  it('prints guidance, exits non-zero and changes nothing', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ahi-cli-'));
    dirs.push(cwd);

    const result = spawnSync(process.execPath, [cli], { cwd, encoding: 'utf8', stdio: 'pipe' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('대화형 터미널');
    expect(result.stderr).toContain(RUN_COMMAND);
    expect(readdirSync(cwd)).toEqual([]);
  });
});

describe('README', () => {
  it('shows the command for the current version', () => {
    expect(readFileSync('README.md', 'utf8')).toContain(`\n${RUN_COMMAND}\n`);
  });
});
