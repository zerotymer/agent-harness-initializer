#!/usr/bin/env node
import { render } from 'ink';
import { App } from './app/App.js';
import { checkInteractive } from './terminal.js';

const check = checkInteractive(process.stdin, process.stdout);

if (check.ok) {
  // Ink restores raw mode and the cursor when it unmounts, including on Ctrl+C.
  const instance = render(<App cwd={process.cwd()} />);
  const stop = () => {
    instance.unmount();
  };
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop);
  try {
    await instance.waitUntilExit();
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
