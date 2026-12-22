import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Platform } from '../src/external/process.js';

/**
 * Puts a command written in Node (CommonJS) into `dir`: a script with a
 * shebang, or on Windows a `.cmd` wrapper like the ones npm installs, so the
 * real way of starting it is tested on every OS.
 */
export async function fakeCommand(dir: string, name: string, body: string): Promise<void> {
  if (process.platform === 'win32') {
    await writeFile(join(dir, `${name}.js`), body);
    await writeFile(join(dir, `${name}.cmd`), `@"${process.execPath}" "%~dp0${name}.js" %*\r\n`);
    return;
  }
  await writeFile(join(dir, name), `#!${process.execPath}\n${body}`);
  await chmod(join(dir, name), 0o755);
}

/** This OS, with only `path` to search for commands. */
export const platformWith = (path: string): Platform => ({
  os: process.platform,
  env: { PATH: path },
});
