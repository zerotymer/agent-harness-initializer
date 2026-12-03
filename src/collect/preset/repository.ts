import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { AGENT_IDS, type AgentId } from '../../external/agents.js';
import { hookSupport } from '../../external/hooks.js';
import { checkRule, findBundle } from '../../external/permissions.js';
import { checkNoSymlinks, isNotFound, normalizeRelativePath } from '../../plan/paths.js';
import { validateSelection } from '../../plan/structure.js';
import { templateVariables } from '../../plan/template.js';
import { type Manifest, type RegistryEntry, parseManifest, parseRegistry } from './schema.js';

export const REGISTRY_FILE = 'harness-registry.json';
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export class PresetError extends Error {
  constructor(readonly errors: readonly string[]) {
    super(errors.join('\n'));
  }
}

/** A file referenced by a manifest, read and hashed. Paths are repository-relative. */
export interface PresetFile {
  readonly path: string;
  readonly text: string;
  readonly sha256: string;
}

/** A feature the tool cannot apply; shown with its reason and never selected. */
export interface Unsupported {
  readonly kind: 'agent' | 'hook' | 'guidance';
  readonly id: string;
  readonly reason: string;
}

export interface LoadedPreset {
  readonly entry: RegistryEntry;
  readonly manifest: Manifest;
  /** Repository-relative path of the manifest. */
  readonly manifestPath: string;
  readonly manifestSha256: string;
  /** Keyed by the manifest's `source` value. */
  readonly files: ReadonlyMap<string, PresetFile>;
  readonly unsupported: readonly Unsupported[];
}

async function readJson(root: string, path: string): Promise<unknown> {
  const buffer = await readLimited(root, path, MAX_JSON_BYTES);
  try {
    return JSON.parse(buffer.toString('utf8')) as unknown;
  } catch (error) {
    throw new PresetError([`${path}: JSON 형식이 아닙니다 (${(error as Error).message})`]);
  }
}

/** Reads a regular file inside the repository, refusing links, escapes and large files. */
async function readLimited(root: string, path: string, limit: number): Promise<Buffer> {
  const checked = normalizeRelativePath(path);
  if (!checked.ok) throw new PresetError([`${path}: ${checked.reason}`]);
  const link = await checkNoSymlinks(root, checked.path);
  if (!link.ok) throw new PresetError([`${path}: ${link.reason}`]);
  const absolute = join(root, checked.path);
  try {
    const info = await stat(absolute);
    if (!info.isFile()) throw new PresetError([`${path}: 파일이 아닙니다.`]);
    if (info.size > limit) {
      throw new PresetError([`${path}: 파일이 너무 큽니다 (최대 ${String(limit / 1024)}KB).`]);
    }
    return await readFile(absolute);
  } catch (error) {
    if (isNotFound(error)) throw new PresetError([`${path}: 파일이 없습니다.`]);
    throw error;
  }
}

/** Lists the presets of a repository from its catalog. */
export async function readRegistry(root: string): Promise<readonly RegistryEntry[]> {
  const parsed = parseRegistry(await readJson(root, REGISTRY_FILE), REGISTRY_FILE);
  if (!parsed.ok) throw new PresetError(parsed.errors);
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.value.presets) {
    if (seen.has(entry.id))
      errors.push(`${REGISTRY_FILE}: preset ID가 중복되었습니다: ${entry.id}`);
    seen.add(entry.id);
    const manifest = normalizeRelativePath(entry.manifest);
    if (!manifest.ok)
      errors.push(`${REGISTRY_FILE}: ${entry.id}의 manifest 경로: ${manifest.reason}`);
  }
  if (errors.length > 0) throw new PresetError(errors);
  return parsed.value.presets;
}

function duplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return [...repeated];
}

/** Resolves a manifest-relative source to a repository-relative path inside the repository. */
function resolveSource(manifestDir: string, source: string): string | undefined {
  const checked = normalizeRelativePath(source);
  if (!checked.ok) return undefined;
  return manifestDir === '.' ? checked.path : `${manifestDir}/${checked.path}`;
}

/**
 * Loads and fully validates one preset before anything is changed: schema,
 * IDs, references, paths and the files it points to. Features the tool
 * cannot apply are reported in `unsupported` instead of failing.
 */
export async function loadPreset(root: string, entry: RegistryEntry): Promise<LoadedPreset> {
  const manifestPath = normalizeRelativePath(entry.manifest);
  if (!manifestPath.ok) throw new PresetError([`${entry.manifest}: ${manifestPath.reason}`]);
  const raw = await readLimited(root, manifestPath.path, MAX_JSON_BYTES);
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8')) as unknown;
  } catch (error) {
    throw new PresetError([
      `${manifestPath.path}: JSON 형식이 아닙니다 (${(error as Error).message})`,
    ]);
  }
  const parsed = parseManifest(json, manifestPath.path);
  if (!parsed.ok) throw new PresetError(parsed.errors);
  const manifest = parsed.value;
  const where = manifestPath.path;
  const errors: string[] = [];
  const unsupported: Unsupported[] = [];

  if (manifest.id !== entry.id) {
    errors.push(`${where}: manifest ID(${manifest.id})가 카탈로그 ID(${entry.id})와 다릅니다.`);
  }
  for (const [name, list] of [
    ['skills', manifest.skills],
    ['hooks', manifest.hooks],
    ['files', manifest.files],
    ['guidance', manifest.guidance],
    ['permissions', manifest.permissions ?? []],
  ] as const) {
    for (const id of duplicates(list.map((item) => item.id))) {
      errors.push(`${where}: ${name}의 ID가 중복되었습니다: ${id}`);
    }
  }
  for (const set of manifest.permissions ?? []) {
    if (set.bundle !== undefined && findBundle(set.bundle) === undefined) {
      errors.push(`${where}: ${set.id}의 bundle을 찾을 수 없습니다: ${set.bundle}`);
    }
    for (const rule of set.rules ?? []) {
      const problem = checkRule(rule);
      if (problem !== undefined) errors.push(`${where}: ${set.id}: ${problem}`);
      const path = 'read' in rule ? rule.read : 'edit' in rule ? rule.edit : undefined;
      const variables = path === undefined ? undefined : templateVariables(path);
      if (variables !== undefined && !variables.ok) {
        errors.push(...variables.errors.map((error) => `${where}: ${set.id}: ${error}`));
      }
    }
  }
  for (const id of duplicates(manifest.agents)) {
    errors.push(`${where}: agents에 같은 값이 중복되었습니다: ${id}`);
  }

  const paths = validateSelection(manifest.defaults.paths);
  if (!paths.ok) errors.push(...paths.errors.map((error) => `${where}: defaults.paths ${error}`));

  const declared = new Set(manifest.agents);
  const known = (agent: string): agent is AgentId =>
    (AGENT_IDS as readonly string[]).includes(agent);
  for (const agent of manifest.agents) {
    if (!known(agent)) {
      unsupported.push({
        kind: 'agent',
        id: agent,
        reason: `알 수 없는 agent 어댑터입니다: ${agent}`,
      });
    }
  }
  for (const item of [...manifest.hooks, ...manifest.guidance]) {
    if (!declared.has(item.agent)) {
      errors.push(`${where}: ${item.id}의 agent(${item.agent})가 agents에 선언되지 않았습니다.`);
    }
  }
  for (const hook of manifest.hooks) {
    // Hook scripts run as `node <script>` on every OS (BUNDLE_SPEC §5).
    if (!hook.source.endsWith('.mjs')) {
      errors.push(`${where}: ${hook.id}의 source는 Node 스크립트(.mjs)여야 합니다: ${hook.source}`);
    }
    const reason = known(hook.agent)
      ? hookSupport(hook.agent, hook.event)
      : `알 수 없는 agent 어댑터입니다: ${hook.agent}`;
    if (reason !== undefined) unsupported.push({ kind: 'hook', id: hook.id, reason });
  }
  for (const item of manifest.guidance) {
    if (!known(item.agent)) {
      unsupported.push({
        kind: 'guidance',
        id: item.id,
        reason: `알 수 없는 agent 어댑터입니다: ${item.agent}`,
      });
    }
  }

  const destinations = new Map<string, string>();
  for (const file of manifest.files) {
    const destination = normalizeRelativePath(file.destination.path);
    if (!destination.ok) {
      errors.push(`${where}: ${file.id}의 destination.path: ${destination.reason}`);
      continue;
    }
    const key = destination.path.toLowerCase();
    const other = destinations.get(key);
    if (other !== undefined) {
      errors.push(`${where}: ${file.id}와 ${other}의 대상 파일이 같습니다: ${destination.path}`);
    }
    destinations.set(key, file.id);
  }

  const manifestDir = posix.dirname(manifestPath.path);
  const files = new Map<string, PresetFile>();
  const sources = [
    ...manifest.files.map((item) => ({ id: item.id, source: item.source, template: false })),
    ...manifest.hooks.map((item) => ({ id: item.id, source: item.source, template: false })),
    ...manifest.guidance.map((item) => ({ id: item.id, source: item.source, template: true })),
  ];
  for (const item of sources) {
    const path = resolveSource(manifestDir, item.source);
    if (path === undefined) {
      errors.push(
        `${where}: ${item.id}의 source가 manifest 폴더를 벗어나거나 잘못되었습니다: ${item.source}`,
      );
      continue;
    }
    try {
      const buffer = await readLimited(root, path, MAX_FILE_BYTES);
      const text = buffer.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(buffer)) {
        errors.push(`${path}: UTF-8 텍스트 파일이 아닙니다.`);
        continue;
      }
      if (item.template) {
        const variables = templateVariables(text);
        if (!variables.ok) errors.push(...variables.errors.map((error) => `${path}: ${error}`));
      }
      files.set(item.source, { path, text, sha256: sha256(buffer) });
    } catch (error) {
      if (error instanceof PresetError) errors.push(...error.errors);
      else throw error;
    }
  }

  if (errors.length > 0) throw new PresetError(errors);
  return {
    entry,
    manifest,
    manifestPath: manifestPath.path,
    manifestSha256: sha256(raw),
    files,
    unsupported,
  };
}

/** The built-in default preset: no files, no skills or hooks, default paths. */
export const BUILTIN_MANIFEST: Manifest = {
  schemaVersion: 1,
  id: 'default',
  version: '1.0.0',
  name: '기본 설정',
  description: '내장 기본값. 외부 저장소 없이 지시서 구조와 안내 문서만 만듭니다.',
  license: 'MIT',
  agents: [],
  defaults: {
    paths: {
      instructions: 'instructions',
      references: 'references',
      output: '.output',
      scripts: '.scripts',
    },
    database: false,
  },
  skills: [],
  hooks: [],
  files: [],
  guidance: [],
  referenceLinks: [],
};

export const BUILTIN_PRESET: LoadedPreset = {
  entry: {
    id: BUILTIN_MANIFEST.id,
    name: BUILTIN_MANIFEST.name,
    description: BUILTIN_MANIFEST.description,
    manifest: '(내장)',
  },
  manifest: BUILTIN_MANIFEST,
  manifestPath: '(내장)',
  manifestSha256: sha256(JSON.stringify(BUILTIN_MANIFEST)),
  files: new Map(),
  unsupported: [],
};
