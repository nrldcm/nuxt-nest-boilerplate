import { resourceAttribute, type ResourceType } from './attributes.js';
import { isComparison, isRef } from './condition.js';
import type { Residual } from './evaluator.js';

export interface SqlFragment {
  sql: string;
  params: Record<string, unknown>;
}

export interface SqlContext {
  resourceType: ResourceType;
  alias: string;
  escape: (identifier: string) => string;
  nextParam: () => string;
}

export class UntranslatableConditionError extends Error {}

/**
 * Translates a residual condition into a WHERE fragment that behaves the same on
 * PostgreSQL, MySQL and SQL Server. Every predicate is null-safe and two-valued, so
 * NOT/AND/OR compose exactly like the in-memory evaluator. Column names come only
 * from the attribute registry; values are always bound parameters.
 */
export function residualToSql(residual: Residual, context: SqlContext): SqlFragment {
  const params: Record<string, unknown> = {};

  const translate = (node: Residual): string => {
    if (node === true) return '1=1';
    if (node === false) return '1=0';
    if ('all' in node) return `(${node.all.map(translate).join(' AND ')})`;
    if ('any' in node) return `(${node.any.map(translate).join(' OR ')})`;
    if ('not' in node) return `(NOT ${translate(node.not)})`;
    if (!isComparison(node) || !node.attr.startsWith('resource.') || isRef(node.value)) {
      throw new UntranslatableConditionError(`Cannot translate ${JSON.stringify(node)} to SQL`);
    }

    const definition = resourceAttribute(context.resourceType, node.attr.slice('resource.'.length));
    if (!definition?.column) throw new UntranslatableConditionError(`No column for ${node.attr}`);
    const column = `${context.escape(context.alias)}.${context.escape(definition.column)}`;
    const bind = (value: unknown) => {
      const name = context.nextParam();
      params[name] = value;
      return name;
    };

    switch (node.op) {
      case 'exists':
        return `(${column} IS NOT NULL)`;
      case 'eq':
        return `(${column} IS NOT NULL AND ${column} = :${bind(node.value)})`;
      case 'ne':
        return `(${column} IS NULL OR ${column} <> :${bind(node.value)})`;
      case 'gt':
        return `(${column} IS NOT NULL AND ${column} > :${bind(node.value)})`;
      case 'gte':
        return `(${column} IS NOT NULL AND ${column} >= :${bind(node.value)})`;
      case 'lt':
        return `(${column} IS NOT NULL AND ${column} < :${bind(node.value)})`;
      case 'lte':
        return `(${column} IS NOT NULL AND ${column} <= :${bind(node.value)})`;
      case 'in':
      case 'nin': {
        const values = Array.isArray(node.value) ? node.value : [];
        if (values.length === 0) return node.op === 'in' ? '1=0' : '1=1';
        const name = bind(values);
        return node.op === 'in'
          ? `(${column} IS NOT NULL AND ${column} IN (:...${name}))`
          : `(${column} IS NULL OR ${column} NOT IN (:...${name}))`;
      }
      default:
        throw new UntranslatableConditionError(`Operator ${node.op} is not supported on resource attributes`);
    }
  };

  return { sql: translate(residual), params };
}
