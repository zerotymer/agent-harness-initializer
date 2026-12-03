import type { PathSelection } from './structure.js';

/**
 * Guidance templates (BUNDLE_SPEC §5). Only `{{paths.instructions}}`,
 * `{{paths.references}}`, `{{paths.output}}` and `{{paths.scripts}}`; any
 * other `{{...}}` is an error. No expressions, no code.
 */
export const TEMPLATE_VARIABLES = ['instructions', 'references', 'output', 'scripts'] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

export type TemplateCheck =
  | { readonly ok: true; readonly variables: readonly TemplateVariable[] }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Lists the variables a template uses, or why it is invalid. */
export function templateVariables(text: string): TemplateCheck {
  const errors: string[] = [];
  const used = new Set<TemplateVariable>();
  for (const match of text.matchAll(PLACEHOLDER)) {
    const name = /^paths\.([a-z]+)$/.exec(match[1] ?? '')?.[1];
    if (name !== undefined && (TEMPLATE_VARIABLES as readonly string[]).includes(name)) {
      used.add(name as TemplateVariable);
    } else {
      errors.push(`지원하지 않는 템플릿 변수입니다: ${match[0]}`);
    }
  }
  const leftover = text.replace(PLACEHOLDER, '');
  if (leftover.includes('{{') || leftover.includes('}}')) {
    errors.push('닫히지 않았거나 잘못된 {{ }} 표기가 있습니다.');
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, variables: [...used] };
}

export type Rendered =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Fills in project-relative paths. Using a path that is not created is an error. */
export function renderTemplate(text: string, selection: PathSelection): Rendered {
  const check = templateVariables(text);
  if (!check.ok) return check;
  const missing = check.variables.filter((name) => selection[name] === undefined);
  if (missing.length > 0) {
    return {
      ok: false,
      errors: missing.map((name) => `생성하지 않는 경로의 변수를 사용했습니다: {{paths.${name}}}`),
    };
  }
  return {
    ok: true,
    text: text.replace(PLACEHOLDER, (_whole, expression: string) => {
      const name = expression.slice('paths.'.length) as TemplateVariable;
      return selection[name] ?? '';
    }),
  };
}
