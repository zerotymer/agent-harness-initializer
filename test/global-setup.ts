import { execFileSync } from 'node:child_process';

// The CLI tests run the compiled entry point, so build once before the suite.
export default function setup(): void {
  execFileSync('npx', ['tsc', '-p', 'tsconfig.build.json'], { stdio: 'inherit' });
}
