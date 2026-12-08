#!/usr/bin/env node
import { render } from 'ink';
import { App } from './app/App.js';
import { checkInteractive } from './terminal.js';

const check = checkInteractive(process.stdin, process.stdout);

if (check.ok) {
  // Ink restores raw mode and the cursor when it unmounts. Ctrl+C is handled by
  // the app: before applying it cancels, while applying it stops before the next item.
  const instance = render(<App cwd={process.cwd()} />, { exitOnCtrlC: false });
  const stop = () => {
    instance.unmount();
  };
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop);
  try {
    const message = await instance.waitUntilExit();
    // Printed after the TUI is gone, e.g. the manual install command (SPEC §3).
    if (typeof message === 'string' && message !== '') process.stdout.write(`\n${message}\n`);
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
  }
} else {
  process.stderr.write(check.message);
  process.exitCode = 1;
}
