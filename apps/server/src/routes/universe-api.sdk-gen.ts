/**
 * Renders packages/universe-sdk/src/types.gen.ts from the OpenAPI document,
 * so the SDK's types are the server's schemas. Regenerate with
 *   pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
 * packages/universe-sdk/test/client.test.ts fails when the checked-in file is stale.
 */
import { ROUTES, buildOpenApiDocument } from './universe-api.openapi';

type Json = Record<string, any>;

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function comment(text: string | undefined, indent: string): string {
  if (!text) return '';
  return `${indent}/** ${text.replace(/\*\//g, '*\\/')} */\n`;
}

function literal(v: unknown): string {
  return JSON.stringify(v).replace(/"/g, "'");
}

function union(parts: string[]): string {
  const uniq = [...new Set(parts)];
  return uniq.length ? uniq.join(' | ') : 'never';
}

function render(schema: Json | undefined, indent = ''): string {
  if (!schema || Object.keys(schema).length === 0) return 'unknown';
  if (schema.$ref) return String(schema.$ref).split('/').pop()!;
  if (schema.anyOf || schema.oneOf) {
    return union((schema.anyOf ?? schema.oneOf).map((s: Json) => wrap(render(s, indent))));
  }
  if (schema.const !== undefined) return literal(schema.const);
  if (schema.enum) return union(schema.enum.map(literal));
  if (Array.isArray(schema.type)) {
    return union(schema.type.map((t: string) => wrap(render({ ...schema, type: t }, indent))));
  }
  switch (schema.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      return `Array<${render(schema.items, indent)}>`;
    case 'object':
      return renderObject(schema, indent);
    default:
      return 'unknown';
  }
}

function wrap(t: string) {
  return t.includes('=>') ? `(${t})` : t;
}

function renderObject(schema: Json, indent: string): string {
  const props: Record<string, Json> = schema.properties ?? {};
  const extra = schema.additionalProperties;
  if (Object.keys(props).length === 0 && extra && typeof extra === 'object') {
    const value = render(extra, indent);
    if (schema.propertyNames?.enum) {
      return `Partial<Record<${union(schema.propertyNames.enum.map(literal))}, ${value}>>`;
    }
    return `Record<string, ${value}>`;
  }
  const required = new Set<string>(schema.required ?? []);
  const inner = indent + '  ';
  const lines = Object.entries(props).map(([key, value]) => {
    const name = IDENT.test(key) ? key : literal(key);
    const opt = required.has(key) ? '' : '?';
    return `${comment(value.description, inner)}${inner}${name}${opt}: ${render(value, inner)};`;
  });
  return `{\n${lines.join('\n')}\n${indent}}`;
}

function pascal(id: string) {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

export function renderSdkTypes(): string {
  const doc = buildOpenApiDocument();
  const out: string[] = [
    '// Generated from the LOAR Universe API OpenAPI document. Do not edit.',
    '// Regenerate: pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts',
    '/* eslint-disable */',
    '',
  ];
  for (const [name, schema] of Object.entries<Json>(doc.components.schemas)) {
    out.push(`${comment(schema.description, '')}export type ${name} = ${render(schema)};`, '');
  }
  for (const route of ROUTES) {
    if (!route.bodyFrom) continue;
    const path = '/v1/universes' + route.path.replace(/:([A-Za-z]+)/g, (_m, p) => `{${p}}`);
    const op = doc.paths[path][route.method];
    const body = op.requestBody?.content?.['application/json']?.schema;
    if (!body) continue;
    out.push(
      `/** Body of ${route.method.toUpperCase()} ${path}. */`,
      `export type ${pascal(route.operationId)}Input = ${render(body)};`,
      ''
    );
  }
  out.push(
    `export const WEBHOOK_EVENTS = ${literal(doc['x-webhook-events'])} as const;`,
    'export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];',
    ''
  );
  return out.join('\n');
}
