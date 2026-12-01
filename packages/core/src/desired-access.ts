import type { TableColumns } from "#/database-adapter";
import type { ColumnRule, GlobalColumnRule } from "#/project-config";

/** The Project Config's Column Allowlist and Global Column Allowlist. */
export interface ColumnAllowlistConfig {
  readonly columnAllowlist: Readonly<Record<string, Readonly<Record<string, ColumnRule>>>>;
  readonly globalColumnAllowlist: Readonly<Record<string, GlobalColumnRule>>;
}

/** A column's rule: the table's own rule, else the global one, else none. */
function ruleFor(
  column: string,
  tableRules: Readonly<Record<string, ColumnRule>>,
  globalRules: Readonly<Record<string, GlobalColumnRule>>,
): ColumnRule | undefined {
  if (Object.hasOwn(tableRules, column)) {
    return tableRules[column];
  }
  return Object.hasOwn(globalRules, column) ? globalRules[column] : undefined;
}

/**
 * Resolves the Column Allowlist against the database's base-table columns, matching names exactly
 * (ADR 0011). Obfuscated Columns count as hidden until they are supported.
 */
export function resolveFullColumns(
  { columnAllowlist, globalColumnAllowlist }: ColumnAllowlistConfig,
  tableColumns: TableColumns,
): TableColumns {
  const full = new Map<string, readonly string[]>();
  for (const [table, columns] of tableColumns) {
    if (!Object.hasOwn(columnAllowlist, table)) {
      continue;
    }
    const tableRules = columnAllowlist[table] ?? {};
    const fullColumns = columns.filter(
      (column) => ruleFor(column, tableRules, globalColumnAllowlist) === "full",
    );
    if (fullColumns.length > 0) {
      full.set(table, fullColumns);
    }
  }
  return full;
}
