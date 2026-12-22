import { createRequire } from 'node:module';

const manifest = createRequire(import.meta.url)('../package.json') as { readonly version: string };

export const VERSION = manifest.version;

/**
 * How users start this version. It is released on GitHub, not on npm, so
 * `npx agent-harness-initializer` would run whatever someone else registers
 * under that name. The URL names the version because npx keeps running its
 * cached copy of a "latest" URL.
 */
export const RUN_COMMAND = `npx https://github.com/zerotymer/agent-harness-initializer/releases/download/v${VERSION}/agent-harness-initializer-${VERSION}.tgz`;
