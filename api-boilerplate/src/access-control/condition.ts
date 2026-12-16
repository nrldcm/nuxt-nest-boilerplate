import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { lookupAttribute, type AttributeDefinition, type ResourceType } from './attributes.js';

export const OPERATORS = ['eq', 'ne', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'cidr'] as const;
export type Operator = (typeof OPERATORS)[number];

export type Scalar = string | number | boolean;
export type Operand = Scalar | Scalar[] | { ref: string };

export interface Comparison {
  attr: string;
  op: Operator;
  value?: Operand;
}

export type Condition = { all: Condition[] } | { any: Condition[] } | { not: Condition } | Comparison;

const MAX_DEPTH = 6;
const MAX_NODES = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const scalarSchema = z.union([z.string().max(256), z.number().finite(), z.boolean()]);

const comparisonSchema = z
  .strictObject({
    attr: z.string().max(64).describe('Attribute path: subject.*, resource.* or env.*'),
    op: z.enum(OPERATORS),
    value: z
      .union([scalarSchema, z.array(scalarSchema).max(100), z.strictObject({ ref: z.string().max(64) })])
      .optional()
      .describe('A literal, a list of literals, or { "ref": "subject.<attr>" | "env.<attr>" }'),
  })
  .meta({ id: 'Comparison' });

export const conditionSchema: z.ZodType<Condition> = z
  .lazy(() =>
    z.union([
      z.strictObject({ all: z.array(conditionSchema).min(1).max(20) }),
      z.strictObject({ any: z.array(conditionSchema).min(1).max(20) }),
      z.strictObject({ not: conditionSchema }),
      comparisonSchema,
    ]),
  )
  .meta({ id: 'Condition', description: 'ABAC condition expression' });

export function isComparison(condition: Condition): condition is Comparison {
  return 'attr' in condition;
}

export function isRef(value: Operand | undefined): value is { ref: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scalarMatches(definition: AttributeDefinition, value: Scalar): string | null {
  switch (definition.type) {
    case 'number':
      return typeof value === 'number' ? null : 'expects a number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'expects a boolean';
    case 'uuid':
      return typeof value === 'string' && UUID.test(value) ? null : 'expects a lower-case UUID';
    case 'ip':
      return typeof value === 'string' && isIP(value) !== 0 ? null : 'expects an IP address';
    default:
      if (typeof value !== 'string') return 'expects a string';
      if (definition.enum) return definition.enum.includes(value) ? null : `expects one of ${definition.enum.join(', ')}`;
      return value === value.trim().toLowerCase() ? null : 'expects a trimmed lower-case string';
  }
}

export function parseCidrs(value: Operand | undefined): BlockList | null {
  const list = Array.isArray(value) ? value : [value];
  const blocks = new BlockList();
  for (const entry of list) {
    if (typeof entry !== 'string') return null;
    const [address, prefixText] = entry.split('/');
    const family = isIP(address ?? '');
    const prefix = Number(prefixText);
    if (!family || !Number.isInteger(prefix) || prefix < 0 || prefix > (family === 4 ? 32 : 128)) return null;
    blocks.addSubnet(address!, prefix, family === 4 ? 'ipv4' : 'ipv6');
  }
  return list.length > 0 ? blocks : null;
}

function validateComparison(node: Comparison, resourceTypes: readonly ResourceType[], path: string): string[] {
  const left = lookupAttribute(node.attr, resourceTypes);
  if (!left) return [`${path}: unknown attribute "${node.attr}" for ${resourceTypes.join(', ') || 'this action'}`];

  if (node.op === 'exists') return node.value === undefined ? [] : [`${path}: "exists" takes no value`];
  if (node.value === undefined) return [`${path}: "${node.op}" needs a value`];

  let right: AttributeDefinition | undefined;
  if (isRef(node.value)) {
    if (!/^(subject|env)\./.test(node.value.ref)) return [`${path}: a ref must point to subject.* or env.*`];
    right = lookupAttribute(node.value.ref, resourceTypes);
    if (!right) return [`${path}: unknown attribute "${node.value.ref}"`];
  }

  const error = (message: string) => [`${path}: ${node.attr} ${node.op} ${message}`];
  const scalarList = (values: Operand) => {
    if (!Array.isArray(values) || values.length === 0) return error('expects a non-empty list');
    const problem = (values as Scalar[]).map((v) => scalarMatches(left, v)).find((p) => p !== null);
    return problem ? error(problem) : [];
  };

  switch (node.op) {
    case 'eq':
    case 'ne':
      if (left.type === 'string[]') return error('cannot compare a list; use contains');
      if (right) return right.type === left.type ? [] : error(`cannot compare ${left.type} with ${right.type}`);
      if (Array.isArray(node.value)) return error('expects a single value');
      {
        const problem = scalarMatches(left, node.value as Scalar);
        return problem ? error(problem) : [];
      }
    case 'in':
    case 'nin':
      if (left.type === 'string[]') return error('cannot test a list; use contains');
      if (right) return right.type === 'string[]' && left.type === 'string' ? [] : error('ref must be a string list');
      return scalarList(node.value);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      if (left.type !== 'number') return error('needs a number attribute');
      if (right) return right.type === 'number' ? [] : error('ref must be a number');
      return typeof node.value === 'number' ? [] : error('expects a number');
    case 'contains':
      if (left.type !== 'string[]') return error('needs a list attribute');
      if (right) return right.type === 'string' ? [] : error('ref must be a string');
      if (Array.isArray(node.value)) return error('expects a single value');
      return typeof node.value === 'string' && node.value === node.value.trim().toLowerCase()
        ? []
        : error('expects a trimmed lower-case string');
    case 'cidr':
      if (left.type !== 'ip') return error('needs an ip attribute');
      if (right) return error('takes CIDR literals only');
      return parseCidrs(node.value) ? [] : error('expects CIDR blocks such as "10.0.0.0/8"');
  }
}

/** Semantic validation against the attribute registry. Returns human-readable errors. */
export function validateCondition(condition: Condition, resourceTypes: readonly ResourceType[]): string[] {
  const errors: string[] = [];
  let nodes = 0;
  const visit = (node: Condition, depth: number, path: string) => {
    nodes += 1;
    if (depth > MAX_DEPTH) return void errors.push(`${path}: nested deeper than ${MAX_DEPTH} levels`);
    if (nodes > MAX_NODES) return void errors.push(`condition has more than ${MAX_NODES} nodes`);
    if ('all' in node) return node.all.forEach((child, i) => visit(child, depth + 1, `${path}.all[${i}]`));
    if ('any' in node) return node.any.forEach((child, i) => visit(child, depth + 1, `${path}.any[${i}]`));
    if ('not' in node) return visit(node.not, depth + 1, `${path}.not`);
    errors.push(...validateComparison(node, resourceTypes, path));
  };
  visit(condition, 0, 'condition');
  return errors;
}
