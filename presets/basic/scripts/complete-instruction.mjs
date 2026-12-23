// Completes one work instruction: appends a line to completed.log and moves
// the file to .completed/<UUID>.md, following the rules in the instructions
// folder's README.md.
//
//   node <scripts folder>/complete-instruction.mjs <NNNN or file name>
//
// Everything is checked before the first write. The log line comes first, so
// a run that stops halfway is finished by running the same command again.
// The backlog database is not touched.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

class Problem extends Error {}

/** The project's instructions folder, from harness.json above this script. */
function instructionsDir() {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'harness.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Problem('harness.json을 찾을 수 없습니다.');
    dir = parent;
  }
  let path;
  try {
    path = JSON.parse(readFileSync(join(dir, 'harness.json'), 'utf8'))?.paths?.instructions;
  } catch (error) {
    throw new Problem(`harness.json을 읽을 수 없습니다: ${error.message}`);
  }
  if (typeof path !== 'string' || path === '') {
    throw new Problem('harness.json에 지시서 경로(paths.instructions)가 없습니다.');
  }
  const found = resolve(dir, path);
  if (!found.startsWith(dir.endsWith(sep) ? dir : dir + sep)) {
    throw new Problem(`지시서 경로가 프로젝트 밖입니다: ${path}`);
  }
  return found;
}

function findInstruction(dir, wanted) {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^\d{4}_.+\.md$/.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name === wanted || (/^\d{4}$/.test(wanted) && name.startsWith(`${wanted}_`)));
  if (names.length === 0) throw new Problem(`진행 중인 지시서가 없습니다: ${wanted}`);
  if (names.length > 1) {
    throw new Problem(
      `순번이 같은 지시서가 여러 개입니다. 파일 이름을 쓰세요: ${names.join(', ')}`,
    );
  }
  return names[0];
}

function readHeader(path, name) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const heading = lines.map((line) => /^#\s+(.+)$/.exec(line)?.[1]).find(Boolean);
  const title = heading?.trim().replace(/^\d{4}\s*[—–-]\s*/, '');
  const uuid = lines
    .map(
      (line) => /^>\s*UUID:\s*([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s*$/i.exec(line)?.[1],
    )
    .find(Boolean)
    ?.toLowerCase();
  if (!title) throw new Problem(`${name}: 제목("# NNNN — 제목")이 없습니다.`);
  if (title.includes('|')) throw new Problem(`${name}: 제목에 "|"를 쓸 수 없습니다.`);
  if (!uuid) throw new Problem(`${name}: 머리말에 올바른 "> UUID: <uuid>"가 없습니다.`);
  return { title, uuid };
}

/** Local time with offset, such as 2026-11-30 12:00:00 +0900. */
function timestamp(date) {
  const two = (value) => String(value).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  const time = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  const minutes = Math.abs(offset);
  return `${day} ${time} ${offset < 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}${two(minutes % 60)}`;
}

function complete(wanted) {
  const dir = instructionsDir();
  const name = findInstruction(dir, wanted);
  const seq = name.slice(0, 4);
  const { title, uuid } = readHeader(join(dir, name), name);

  const target = join(dir, '.completed', `${uuid}.md`);
  if (existsSync(target)) {
    throw new Problem(`같은 UUID로 완료된 지시서가 이미 있습니다: ${uuid}`);
  }
  const logPath = join(dir, 'completed.log');
  const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  const logged = log
    .split(/\r?\n/)
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .find((cells) => cells[1]?.toLowerCase() === uuid);
  if (logged !== undefined && (logged[0] !== seq || logged[2] !== title)) {
    throw new Problem(`completed.log에 같은 UUID의 다른 지시서가 있습니다: ${uuid}`);
  }

  mkdirSync(join(dir, '.completed'), { recursive: true });
  if (logged === undefined) {
    const line = `${seq} | ${uuid} | ${title} | DONE | ${timestamp(new Date())}\n`;
    appendFileSync(logPath, log === '' || log.endsWith('\n') ? line : `\n${line}`);
  }
  try {
    renameSync(join(dir, name), target);
  } catch (error) {
    throw new Problem(
      `완료 기록은 남겼지만 파일을 옮기지 못했습니다. 같은 명령을 다시 실행하세요: ${error.message}`,
    );
  }
  console.log(`완료: ${name} → ${relative(process.cwd(), target)}`);
}

const args = process.argv.slice(2);
try {
  if (args.length !== 1) {
    throw new Problem('사용법: node complete-instruction.mjs <순번 4자리 또는 파일 이름>');
  }
  complete(args[0]);
} catch (error) {
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
