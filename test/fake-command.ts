import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Platform } from '../src/external/process.js';

/**
 * Puts a command written in Node (CommonJS) into `dir` and returns its path:
 * a script with a shebang, or on Windows a `.cmd` wrapper like the ones npm
 * installs, so the real way of starting it is tested on every OS.
 */
export function fakeCommand(dir: string, name: string, body: string): string {
  if (process.platform === 'win32') {
    const wrapper = join(dir, `${name}.cmd`);
    writeFileSync(join(dir, `${name}.js`), body);
    writeFileSync(wrapper, `@"${process.execPath}" "%~dp0${name}.js" %*\r\n`);
    return wrapper;
  }
  const path = join(dir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

/** This OS, with only `path` to search for commands. */
export const platformWith = (path: string): Platform => ({
  os: process.platform,
  env: { PATH: path },
});
