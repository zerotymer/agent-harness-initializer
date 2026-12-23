// SessionStart hook: tells the agent which work instructions are still open.
// Plain stdout becomes session context in Claude Code and Codex. Reads only,
// prints nothing when there is nothing open, and never fails the session.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const MAX_LISTED = 20;
const MAX_TITLE = 100;

const dir = process.env.HARNESS_INSTRUCTIONS_DIR;
const root = process.env.HARNESS_PROJECT_ROOT;

function titleOf(path) {
  try {
    const heading = /^#\s+(.+)$/m.exec(readFileSync(path, 'utf8'))?.[1]?.trim() ?? '';
    const title = heading.replace(/^\d{4}\s*[—–-]\s*/, '');
    return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE)}…` : title;
  } catch {
    return '';
  }
}

if (dir !== undefined && root !== undefined) {
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^\d{4}_.+\.md$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    // No instructions folder in this copy: nothing to report.
  }
  if (names.length > 0) {
    const shown = relative(root, dir).split(sep).join('/');
    const lines = names.slice(0, MAX_LISTED).map((name) => {
      const title = titleOf(join(dir, name));
      return `- ${name}${title === '' ? '' : ` — ${title}`}`;
    });
    if (names.length > MAX_LISTED) lines.push(`- 그 외 ${names.length - MAX_LISTED}개`);
    console.log(`진행 중인 지시서 ${names.length}개 (${shown}/):\n${lines.join('\n')}`);
  }
}
