#!/usr/bin/env node
import { render } from 'ink';
import { App } from './app/App.js';
import { checkInteractive } from './terminal.js';

const check = checkInteractive(process.stdin, process.stdout);

if (check.ok) {
  // Ink restores raw mode and the cursor when it unmounts. Ctrl+C is handled by
  // the app: before applying it cancels, while applying it stops before the next item.
  // SIGTERM and SIGHUP do the same, then exit.
  const shutdown = new AbortController();
  const instance = render(<App cwd={process.cwd()} shutdown={shutdown.signal} />, {
    exitOnCtrlC: false,
  });
  const stop = (code: number) => () => {
    process.exitCode = code;
    // The terminal may be gone (SIGHUP); its errors must not cut the current item short.
    for (const stream of [process.stdin, process.stdout, process.stderr]) {
      stream.on('error', () => undefined);
    }
    shutdown.abort();
  };
  // Kept registered: a repeated signal must not kill the process while it saves the plan.
  process.on('SIGTERM', stop(143));
  process.on('SIGHUP', stop(129));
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
