/**
 * Renders packages/universe-sdk-python/loar_universe/types.py (TypedDicts)
 * from the OpenAPI document. Runs with the TypeScript types in
 * scripts/gen-universe-sdk-types.ts; packages/universe-sdk/test/client.test.ts
 * fails when the checked-in file is stale.
 *
 * Python 3.9 compatible: optional keys use the base-class + total=False
 * pattern instead of NotRequired.
 */
import { ROUTES, buildOpenApiDocument } from './universe-api.openapi';

type Json = Record<string, any>;

const PY_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
]);

interface PyClass {
  name: string;
  doc?: string;
  fields: Array<{ name: string; type: string; required: boolean; doc?: string }>;
}

const pascal = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pyLiteral = (v: unknown) =>
  typeof v === 'boolean' ? (v ? 'True' : 'False') : v === null ? 'None' : JSON.stringify(v);

class Renderer {
  classes: PyClass[] = [];
  private names = new Set<string>();

  type(schema: Json | undefined, hint: string): string {
    if (!schema || Object.keys(schema).length === 0) return 'Any';
    if (schema.$ref) return String(schema.$ref).split('/').pop()!;
    const variants: Json[] | null =
      schema.anyOf ??
      schema.oneOf ??
      (Array.isArray(schema.type)
        ? schema.type.map((t: string) => ({ ...schema, type: t }))
        : null);
    if (variants) {
      const nullable = variants.some((v) => v.type === 'null');
      const rest = [
        ...new Set(variants.filter((v) => v.type !== 'null').map((v) => this.type(v, hint))),
      ];
      const inner = rest.length === 1 ? rest[0] : `Union[${rest.join(', ')}]`;
      return nullable ? `Optional[${inner}]` : inner;
    }
    if (schema.const !== undefined) return `Literal[${pyLiteral(schema.const)}]`;
    if (schema.enum) return `Literal[${schema.enum.map(pyLiteral).join(', ')}]`;
    switch (schema.type) {
      case 'string':
        return 'str';
      case 'integer':
        return 'int';
      case 'number':
        return 'float';
      case 'boolean':
        return 'bool';
      case 'null':
        return 'None';
      case 'array':
        return `List[${this.type(schema.items, `${hint}Item`)}]`;
      case 'object': {
        const props = schema.properties ?? {};
        if (Object.keys(props).length === 0) {
          return `Dict[str, ${this.type(schema.additionalProperties, `${hint}Value`)}]`;
        }
        return this.object(schema, hint);
      }
      default:
        return 'Any';
    }
  }

  object(schema: Json, name: string): string {
    let unique = name;
    for (let i = 2; this.names.has(unique); i++) unique = `${name}${i}`;
    this.names.add(unique);
    const cls: PyClass = { name: unique, doc: schema.description, fields: [] };
    // Reserve the slot first so nested classes come after their parent.
    this.classes.push(cls);
    const required = new Set<string>(schema.required ?? []);
    for (const [key, value] of Object.entries<Json>(schema.properties ?? {})) {
      // Keywords (e.g. `pass`) are fine: renderClass uses the functional
      // TypedDict form for them. Anything else that is not an identifier is not.
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        throw new Error(`Field "${key}" in ${unique} is not a Python identifier`);
      }
      cls.fields.push({
        name: key,
        type: this.type(value, `${unique}${pascal(key)}`),
        required: required.has(key),
        doc: value.description,
      });
    }
    return unique;
  }
}

function renderClass(cls: PyClass): string {
  const keyword = cls.fields.filter((f) => PY_KEYWORDS.has(f.name));
  if (keyword.length) return renderWithKeywords(cls, keyword);
  return renderPlain(cls, []);
}

/**
 * A field named like a Python keyword cannot use class syntax, so those go in
 * functional TypedDict bases (types quoted: they may name later classes).
 */
function renderWithKeywords(cls: PyClass, keyword: PyClass['fields']): string {
  const dict = (fields: PyClass['fields']) =>
    `{${fields.map((f) => `${pyLiteral(f.name)}: ${pyLiteral(f.type)}`).join(', ')}}`;
  const parts: string[] = [];
  const bases: string[] = [];
  const kwReq = keyword.filter((f) => f.required);
  const kwOpt = keyword.filter((f) => !f.required);
  if (kwReq.length) {
    parts.push(`_${cls.name}Kw = TypedDict(${pyLiteral(`_${cls.name}Kw`)}, ${dict(kwReq)})\n`);
    bases.push(`_${cls.name}Kw`);
  }
  if (kwOpt.length) {
    parts.push(
      `_${cls.name}KwOpt = TypedDict(${pyLiteral(`_${cls.name}KwOpt`)}, ${dict(kwOpt)}, total=False)\n`
    );
    bases.push(`_${cls.name}KwOpt`);
  }
  const rest = { ...cls, fields: cls.fields.filter((f) => !PY_KEYWORDS.has(f.name)) };
  return parts.join('\n') + '\n\n' + renderPlain(rest, bases);
}

function renderPlain(cls: PyClass, extraBases: string[]): string {
  const req = cls.fields.filter((f) => f.required);
  const opt = cls.fields.filter((f) => !f.required);
  const body = (fields: PyClass['fields']) =>
    fields
      .map((f) => `${f.doc ? `    #: ${f.doc.replace(/\n/g, ' ')}\n` : ''}    ${f.name}: ${f.type}`)
      .join('\n') || '    pass';
  const doc = cls.doc ? `    """${cls.doc.replace(/"""/g, "'''")}"""\n\n` : '';
  const root = extraBases.length ? extraBases.join(', ') : 'TypedDict';
  if (opt.length === 0) return `class ${cls.name}(${root}):\n${doc}${body(req)}\n`;
  if (req.length === 0) {
    return `class ${cls.name}(${root}, total=False):\n${doc}${body(opt)}\n`;
  }
  return (
    `class _${cls.name}Required(${root}):\n${body(req)}\n\n\n` +
    `class ${cls.name}(_${cls.name}Required, total=False):\n${doc}${body(opt)}\n`
  );
}

export function renderPythonTypes(): string {
  const doc = buildOpenApiDocument();
  const r = new Renderer();
  for (const [name, schema] of Object.entries<Json>(doc.components.schemas)) {
    if (schema.type === 'object' && schema.properties) r.object(schema, name);
    else throw new Error(`Component ${name} is not an object schema`);
  }
  for (const route of ROUTES) {
    if (!route.bodyFrom) continue;
    const path = '/v1/universes' + route.path.replace(/:([A-Za-z]+)/g, (_m, p) => `{${p}}`);
    const body = doc.paths[path][route.method].requestBody?.content?.['application/json']?.schema;
    if (body) r.object(body, `${pascal(route.operationId)}Input`);
  }
  const events = (doc['x-webhook-events'] as string[]).map(pyLiteral).join(', ');
  return [
    '# Generated from the LOAR Universe API OpenAPI document. Do not edit.',
    '# Regenerate: pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts',
    '# fmt: off',
    'from __future__ import annotations',
    '',
    'from typing import Any, Dict, List, Literal, Optional, TypedDict, Union',
    '',
    '',
    ...r.classes.map((c) => renderClass(c) + '\n'),
    `WEBHOOK_EVENTS = (${events},)`,
    `WebhookEvent = Literal[${events}]`,
    '',
  ].join('\n');
}
