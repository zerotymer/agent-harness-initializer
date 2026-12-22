import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// The CLI tests run the compiled entry point, so build once before the suite.
export default function setup(): void {
  // Not through npx: Windows cannot start npx.cmd without a shell.
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { stdio: 'inherit' });
}
