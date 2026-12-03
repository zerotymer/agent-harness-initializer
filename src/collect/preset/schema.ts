import { Ajv, type ErrorObject } from 'ajv';
import type { PermissionRule } from '../../external/permissions.js';

/**
 * JSON Schemas for the preset repository format v1 (BUNDLE_SPEC §3, §4).
 * Strict: unknown fields are errors. Cross-field rules (ID matches, declared
 * agents, file existence, paths) are checked in validate.ts.
 */
export const PRESET_SCHEMA_VERSION = 1;

const id = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' } as const;
const text = { type: 'string', minLength: 1 } as const;
const relativePath = { type: 'string', minLength: 1 } as const;

const permissionRule = {
  type: 'object',
  additionalProperties: false,
  required: ['decision'],
  oneOf: [{ required: ['command'] }, { required: ['read'] }, { required: ['edit'] }],
  properties: {
    decision: { enum: ['allow', 'ask', 'deny'] },
    command: { type: 'array', minItems: 1, items: text },
    read: relativePath,
    edit: relativePath,
  },
} as const;

export const registrySchema = {
  $id: 'https://agent-harness-initializer/schemas/harness-registry.json',
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'presets'],
  properties: {
    schemaVersion: { type: 'integer' },
    presets: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'description', 'manifest'],
        properties: { id, name: text, description: text, manifest: relativePath },
      },
    },
  },
} as const;

export const manifestSchema = {
  $id: 'https://agent-harness-initializer/schemas/harness-preset.json',
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'id',
    'version',
    'name',
    'description',
    'license',
    'agents',
    'defaults',
    'skills',
    'hooks',
    'files',
    'guidance',
    'referenceLinks',
  ],
  properties: {
    schemaVersion: { type: 'integer' },
    id,
    version: {
      type: 'string',
      // SemVer 2.0.0
      pattern:
        '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$',
    },
    name: text,
    description: text,
    license: text,
    agents: { type: 'array', items: text },
    defaults: {
      type: 'object',
      additionalProperties: false,
      required: ['paths', 'database'],
      properties: {
        paths: {
          type: 'object',
          additionalProperties: false,
          required: ['instructions'],
          properties: {
            instructions: relativePath,
            references: relativePath,
            output: relativePath,
            scripts: relativePath,
          },
        },
        database: { type: 'boolean' },
      },
    },
    skills: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'source', 'selected'],
        properties: {
          id,
          source: text,
          selected: { type: 'boolean' },
          names: { type: 'array', items: text },
        },
      },
    },
    hooks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'agent', 'event', 'source', 'selected'],
        properties: {
          id,
          agent: text,
          event: text,
          source: relativePath,
          selected: { type: 'boolean' },
        },
      },
    },
    files: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'source', 'destination'],
        properties: {
          id,
          source: relativePath,
          destination: {
            type: 'object',
            additionalProperties: false,
            required: ['root', 'path'],
            properties: { root: { const: 'scripts' }, path: relativePath },
          },
        },
      },
    },
    guidance: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'agent', 'source'],
        properties: { id, agent: text, source: relativePath },
      },
    },
    // Optional in v1 (instruction 0013): a preset set is either a built-in bundle or its own rules.
    permissions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'selected'],
        oneOf: [{ required: ['bundle'] }, { required: ['rules'] }],
        properties: {
          id,
          description: text,
          selected: { type: 'boolean' },
          bundle: id,
          rules: { type: 'array', minItems: 1, items: permissionRule },
        },
      },
    },
    referenceLinks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'url'],
        properties: { title: text, url: { type: 'string', pattern: '^https://' } },
      },
    },
  },
} as const;

export interface RegistryEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly manifest: string;
}

export interface Registry {
  readonly schemaVersion: number;
  readonly presets: readonly RegistryEntry[];
}

export interface Manifest {
  readonly schemaVersion: number;
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly description: string;
  readonly license: string;
  readonly agents: readonly string[];
  readonly defaults: {
    readonly paths: {
      readonly instructions: string;
      readonly references?: string;
      readonly output?: string;
      readonly scripts?: string;
    };
    readonly database: boolean;
  };
  readonly skills: readonly {
    readonly id: string;
    readonly source: string;
    readonly selected: boolean;
    readonly names?: readonly string[];
  }[];
  readonly hooks: readonly {
    readonly id: string;
    readonly agent: string;
    readonly event: string;
    readonly source: string;
    readonly selected: boolean;
  }[];
  readonly files: readonly {
    readonly id: string;
    readonly source: string;
    readonly destination: { readonly root: 'scripts'; readonly path: string };
  }[];
  readonly guidance: readonly {
    readonly id: string;
    readonly agent: string;
    readonly source: string;
  }[];
  readonly permissions?: readonly PermissionSet[];
  readonly referenceLinks: readonly { readonly title: string; readonly url: string }[];
}

/** A preset's permission set: a built-in bundle by ID, or its own rules. */
export interface PermissionSet {
  readonly id: string;
  readonly description?: string;
  readonly selected: boolean;
  readonly bundle?: string;
  readonly rules?: readonly PermissionRule[];
}

// strictRequired is off so oneOf branches can require properties declared on the parent.
const ajv = new Ajv({ strict: true, strictRequired: false, allErrors: true });
const checkRegistry = ajv.compile<Registry>(registrySchema);
const checkManifest = ajv.compile<Manifest>(manifestSchema);

function describe(errors: ErrorObject[] | null | undefined, file: string): string[] {
  return (errors ?? []).map((error) => {
    const where = error.instancePath === '' ? '(루트)' : error.instancePath;
    const extra =
      error.keyword === 'additionalProperties'
        ? `: ${(error.params as { additionalProperty: string }).additionalProperty}`
        : '';
    return `${file} ${where}: ${error.message ?? error.keyword}${extra}`;
  });
}

export type Checked<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Checks the schema version first so a newer format gets a clear message. */
function check<T>(
  value: unknown,
  file: string,
  validate: ((data: unknown) => data is T) & { errors?: ErrorObject[] | null },
): Checked<T> {
  if (typeof value === 'object' && value !== null && 'schemaVersion' in value) {
    const version = value.schemaVersion;
    if (version !== PRESET_SCHEMA_VERSION) {
      return {
        ok: false,
        errors: [
          `${file}: 지원하지 않는 schemaVersion입니다: ${JSON.stringify(version)} (지원: ${String(PRESET_SCHEMA_VERSION)})`,
        ],
      };
    }
  }
  if (validate(value)) return { ok: true, value };
  return { ok: false, errors: describe(validate.errors, file) };
}

export function parseRegistry(value: unknown, file = 'harness-registry.json'): Checked<Registry> {
  return check(value, file, checkRegistry);
}

export function parseManifest(value: unknown, file = 'harness-preset.json'): Checked<Manifest> {
  return check(value, file, checkManifest);
}
