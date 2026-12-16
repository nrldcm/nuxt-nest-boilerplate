import { isIP } from 'node:net';
import type { EnvironmentAttributes, SubjectAttributes } from './attributes.js';
import { isComparison, isRef, parseCidrs, type Comparison, type Condition, type Operand, type Scalar } from './condition.js';

export interface AttributeBag {
  subject: SubjectAttributes;
  env: EnvironmentAttributes;
  /** Omitted when the record is not known yet: resource comparisons stay residual. */
  resource?: Record<string, unknown>;
}

/** `true`/`false` when decided, otherwise a residual condition over resource attributes only. */
export type Residual = boolean | Condition;

const UNRESOLVED = Symbol('unresolved');

function resolve(path: string, bag: AttributeBag): unknown {
  const dot = path.indexOf('.');
  const scope = path.slice(0, dot);
  const name = path.slice(dot + 1);
  if (scope === 'resource') {
    if (!bag.resource) return UNRESOLVED;
    if (!Object.prototype.hasOwnProperty.call(bag.resource, name)) {
      throw new Error(`Resource attribute "${name}" was not supplied to the access evaluator`);
    }
    return bag.resource[name];
  }
  const source = (scope === 'subject' ? bag.subject : bag.env) as unknown as Record<string, unknown>;
  return Object.prototype.hasOwnProperty.call(source, name) ? source[name] : undefined;
}

function normalizeIp(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return mapped ? mapped[1]! : ip;
}

export function compare(op: Comparison['op'], left: unknown, right: unknown): boolean {
  switch (op) {
    case 'exists':
      return left !== null && left !== undefined;
    case 'eq':
      return left !== null && left !== undefined && left === right;
    case 'ne':
      return left !== right;
    case 'in':
      return left !== null && left !== undefined && Array.isArray(right) && right.includes(left as Scalar);
    case 'nin':
      return !(left !== null && left !== undefined && Array.isArray(right) && right.includes(left as Scalar));
    case 'gt':
      return typeof left === 'number' && typeof right === 'number' && left > right;
    case 'gte':
      return typeof left === 'number' && typeof right === 'number' && left >= right;
    case 'lt':
      return typeof left === 'number' && typeof right === 'number' && left < right;
    case 'lte':
      return typeof left === 'number' && typeof right === 'number' && left <= right;
    case 'contains':
      return Array.isArray(left) && left.includes(right);
    case 'cidr': {
      if (typeof left !== 'string') return false;
      const ip = normalizeIp(left);
      const family = isIP(ip);
      const blocks = parseCidrs(right as Operand);
      return family !== 0 && blocks !== null && blocks.check(ip, family === 4 ? 'ipv4' : 'ipv6');
    }
  }
}

function evaluateComparison(node: Comparison, bag: AttributeBag): Residual {
  let right: unknown = node.value;
  if (isRef(node.value)) {
    right = resolve(node.value.ref, bag);
    if (right === null || right === undefined) return false;
  }
  const left = resolve(node.attr, bag);
  if (left === UNRESOLVED) return { attr: node.attr, op: node.op, value: right as Operand | undefined };
  return compare(node.op, left, right);
}

/**
 * Evaluates what the bag can decide. Comparisons against a null ref are false, so a
 * grant such as `resource.department eq subject.department` never matches for a user
 * without a department.
 */
export function evaluate(condition: Condition | null | undefined, bag: AttributeBag): Residual {
  if (!condition) return true;
  if (isComparison(condition)) return evaluateComparison(condition, bag);

  if ('not' in condition) {
    const inner = evaluate(condition.not, bag);
    return typeof inner === 'boolean' ? !inner : { not: inner };
  }

  const isAll = 'all' in condition;
  const children = isAll ? condition.all : condition.any;
  const residuals: Condition[] = [];
  for (const child of children) {
    const result = evaluate(child, bag);
    if (result === !isAll) return !isAll;
    if (typeof result !== 'boolean') residuals.push(result);
  }
  if (residuals.length === 0) return isAll;
  if (residuals.length === 1) return residuals[0]!;
  return isAll ? { all: residuals } : { any: residuals };
}
