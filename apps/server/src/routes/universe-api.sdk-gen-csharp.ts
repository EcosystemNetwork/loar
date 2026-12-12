/**
 * Renders packages/universe-sdk-csharp/Loar.Universe/Types.g.cs (Newtonsoft
 * POCOs) from the OpenAPI document. Runs with the other SDK types in
 * scripts/gen-universe-sdk-types.ts; packages/universe-sdk/test/client.test.ts
 * fails when the checked-in file is stale.
 *
 * Enum-like fields stay `string` (allowed values in the XML doc) so a value
 * added on the server later never breaks deserialization in a shipped tool.
 */
import { ROUTES, buildOpenApiDocument } from './universe-api.openapi';

type Json = Record<string, any>;

interface CsProp {
  json: string;
  name: string;
  type: string;
  optional: boolean;
  doc?: string;
}
interface CsClass {
  name: string;
  doc?: string;
  props: CsProp[];
}

const pascal = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const VALUE_TYPES = new Set(['bool', 'int', 'double', 'long']);
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

class Renderer {
  classes: CsClass[] = [];
  private names = new Set<string>();

  /** Returns the C# type, without nullability. */
  type(
    schema: Json | undefined,
    hint: string
  ): { type: string; nullable: boolean; values?: unknown[] } {
    if (!schema || Object.keys(schema).length === 0) return { type: 'JToken', nullable: true };
    if (schema.$ref) return { type: String(schema.$ref).split('/').pop()!, nullable: false };
    const variants: Json[] | null =
      schema.anyOf ??
      schema.oneOf ??
      (Array.isArray(schema.type)
        ? schema.type.map((t: string) => ({ ...schema, type: t }))
        : null);
    if (variants) {
      const nullable = variants.some((v) => v.type === 'null');
      const rest = variants.filter((v) => v.type !== 'null');
      if (rest.length === 1) return { ...this.type(rest[0], hint), nullable };
      return { type: 'JToken', nullable: true };
    }
    if (schema.enum || schema.const !== undefined) {
      const values = schema.enum ?? [schema.const];
      return values.every((v: unknown) => typeof v === 'string')
        ? { type: 'string', nullable: false, values }
        : { type: 'JToken', nullable: true };
    }
    switch (schema.type) {
      case 'string':
        return { type: 'string', nullable: false };
      case 'integer':
        return { type: 'int', nullable: false };
      case 'number':
        return { type: 'double', nullable: false };
      case 'boolean':
        return { type: 'bool', nullable: false };
      case 'array': {
        const item = this.type(schema.items, `${hint}Item`);
        return {
          type: `List<${item.type}${item.nullable && item.type !== 'JToken' ? '?' : ''}>`,
          nullable: false,
        };
      }
      case 'object': {
        if (Object.keys(schema.properties ?? {}).length === 0) {
          const value = this.type(schema.additionalProperties, `${hint}Value`);
          return { type: `Dictionary<string, ${value.type}>`, nullable: false };
        }
        return { type: this.object(schema, hint), nullable: false };
      }
      default:
        return { type: 'JToken', nullable: true };
    }
  }

  object(schema: Json, name: string): string {
    let unique = name;
    for (let i = 2; this.names.has(unique); i++) unique = `${name}${i}`;
    this.names.add(unique);
    const cls: CsClass = { name: unique, doc: schema.description, props: [] };
    this.classes.push(cls);
    const required = new Set<string>(schema.required ?? []);
    for (const [key, value] of Object.entries<Json>(schema.properties ?? {})) {
      let prop = pascal(key);
      // A member cannot share its enclosing type's name.
      if (prop === unique) prop = `${prop}Value`;
      const t = this.type(value, `${unique}${pascal(key)}`);
      const allowed = t.values ? `One of: ${t.values.join(', ')}.` : '';
      cls.props.push({
        json: key,
        name: prop,
        type: t.type,
        optional: !required.has(key) || t.nullable,
        doc: [value.description, allowed].filter(Boolean).join(' ') || undefined,
      });
    }
    return unique;
  }
}

function renderClass(cls: CsClass): string {
  const lines: string[] = [];
  if (cls.doc) lines.push(`    /// <summary>${xml(cls.doc)}</summary>`);
  lines.push(`    public sealed class ${cls.name}`, '    {');
  cls.props.forEach((p, i) => {
    if (i > 0) lines.push('');
    if (p.doc) lines.push(`        /// <summary>${xml(p.doc)}</summary>`);
    const attr = p.optional
      ? `[JsonProperty("${p.json}", NullValueHandling = NullValueHandling.Ignore)]`
      : `[JsonProperty("${p.json}")]`;
    lines.push(`        ${attr}`);
    const isValue = VALUE_TYPES.has(p.type);
    const isJToken = p.type === 'JToken';
    const type = p.optional && !isJToken ? `${p.type}?` : isJToken ? 'JToken?' : p.type;
    const init = !p.optional && !isValue ? ' = null!;' : '';
    lines.push(`        public ${type} ${p.name} { get; set; }${init}`);
  });
  lines.push('    }');
  return lines.join('\n');
}

export function renderCSharpTypes(): string {
  const doc = buildOpenApiDocument();
  const r = new Renderer();
  for (const [name, schema] of Object.entries<Json>(doc.components.schemas)) {
    r.object(schema, name === 'Error' ? 'ApiErrorBody' : name);
  }
  for (const route of ROUTES) {
    if (!route.bodyFrom) continue;
    const path = '/v1/universes' + route.path.replace(/:([A-Za-z]+)/g, (_m, p) => `{${p}}`);
    const body = doc.paths[path][route.method].requestBody?.content?.['application/json']?.schema;
    if (body) r.object(body, `${pascal(route.operationId)}Input`);
  }
  const events = doc['x-webhook-events'] as string[];
  const constName = (e: string) => e.split(/[._]/).map(pascal).join('');
  return [
    '// <auto-generated>',
    '// Generated from the LOAR Universe API OpenAPI document. Do not edit.',
    '// Regenerate: pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts',
    '// </auto-generated>',
    '#nullable enable',
    'using System.Collections.Generic;',
    'using Newtonsoft.Json;',
    'using Newtonsoft.Json.Linq;',
    '',
    'namespace Loar.Universe',
    '{',
    r.classes.map(renderClass).join('\n\n'),
    '',
    '    /// <summary>Webhook event names.</summary>',
    '    public static class WebhookEvents',
    '    {',
    ...events.map((e) => `        public const string ${constName(e)} = "${e}";`),
    '',
    `        public static readonly string[] All = { ${events.map(constName).join(', ')} };`,
    '    }',
    '}',
    '',
  ].join('\n');
}
