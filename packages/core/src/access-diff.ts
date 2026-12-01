import type {
  AppliedState,
  AppliedView,
  SafeSchemaChanges,
  ServerAddress,
  TableColumns,
  TableEntry,
} from "#/database-adapter";

/** The Full Columns the agent can read now: every table column when unrestricted. */
export function appliedFullColumns(
  applied: AppliedState,
  tableColumns: TableColumns,
): TableColumns {
  if (applied.unrestrictedGrant) {
    return tableColumns;
  }
  if (!applied.safeSchemaGrant || applied.views === null) {
    return new Map();
  }
  return new Map(applied.views.map((view) => [view.name, view.fullColumns]));
}

/** The views Sync leaves after applying `columns`: exactly those, as Sync writes them. */
export function viewsAfterApplying(columns: TableColumns): AppliedView[] {
  return Array.from(columns, ([name, fullColumns]: TableEntry) => ({
    name,
    fullColumns,
    exact: true,
  }));
}

/** Keeps the columns of `desired` that pass `keep`, leaving out tables with none. */
function filterColumns(
  desired: TableColumns,
  keep: (column: string, applied: ReadonlySet<string>) => boolean,
  applied: TableColumns,
): TableColumns {
  const result = new Map<string, readonly string[]>();
  for (const [table, columns] of desired) {
    const appliedColumns = new Set(applied.get(table));
    const kept = columns.filter((column) => keep(column, appliedColumns));
    if (kept.length > 0) {
      result.set(table, kept);
    }
  }
  return result;
}

/** The full columns of both Desired and Applied Access: what applies without approval. */
export function narrowColumns(desired: TableColumns, applied: TableColumns): TableColumns {
  return filterColumns(desired, (column, appliedColumns) => appliedColumns.has(column), applied);
}

/** The desired full columns that Applied Access lacks: the Widening Change. */
export function wideningColumns(desired: TableColumns, applied: TableColumns): TableColumns {
  return filterColumns(desired, (column, appliedColumns) => !appliedColumns.has(column), applied);
}

function sameColumns(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((column, index) => column === b[index]);
}

/**
 * The changes that make the Safe Schema exactly match `target`: views that differ from it, or that
 * aren't exactly as Sync writes them, are replaced, and views outside it are dropped (ADR 0011).
 */
export function safeSchemaChanges(
  target: TableColumns,
  views: readonly AppliedView[],
): SafeSchemaChanges {
  const byName = new Map(views.map((view) => [view.name, view]));
  const replace = new Map<string, readonly string[]>();
  for (const [table, columns] of target) {
    const view = byName.get(table);
    if (view === undefined || !view.exact || !sameColumns(view.fullColumns, columns)) {
      replace.set(table, columns);
    }
  }
  const drop = views.map((view) => view.name).filter((name) => !target.has(name));
  return { replace, drop };
}

export interface PromptContext {
  readonly environment: string;
  readonly database: string;
  readonly server: ServerAddress;
}

function compareNames(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function sortedLines(columns: TableColumns): string[] {
  return [...columns]
    .toSorted(([a]: TableEntry, [b]: TableEntry) => compareNames(a, b))
    .map(([table, names]: TableEntry) => `  ${table}: ${names.toSorted(compareNames).join(", ")}`);
}

/** The approval prompt for a restricted Environment's Widening Change, listing every column. */
export function restrictedWideningPrompt(
  { environment, database, server }: PromptContext,
  widening: TableColumns,
): string {
  return [
    `Approve a Widening Change for the Environment "${environment}"?`,
    "",
    `The agent will be able to read these columns of the database "${database}" on ${server.host}:${server.port}:`,
    "",
    "Full values:",
    ...sortedLines(widening),
  ].join("\n");
}
