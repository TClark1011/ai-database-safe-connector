import type {
  AgentTarget,
  SafeSchemaChanges,
  TableColumns,
  TableEntry,
} from "@ai-database-safety-experiment/core";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { quoteId } from "#/connection";
import { grantSelect, revokeSelect, unlessNonexistingGrant } from "#/grants";

interface ColumnRow extends RowDataPacket {
  readonly tableName: string;
  readonly columnName: string;
}

/** Reads the columns of the database's base tables, in column order (ADR 0011). */
export async function readTableColumns(admin: Connection, database: string): Promise<TableColumns> {
  const [rows] = await admin.query<ColumnRow[]>(
    `SELECT c.TABLE_NAME AS tableName, c.COLUMN_NAME AS columnName
       FROM information_schema.COLUMNS c
       JOIN information_schema.TABLES t
         ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
       WHERE c.TABLE_SCHEMA = ? AND t.TABLE_TYPE = 'BASE TABLE'
       ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`,
    [database],
  );
  const columns = new Map<string, string[]>();
  for (const { tableName, columnName } of rows) {
    const list = columns.get(tableName) ?? [];
    list.push(columnName);
    columns.set(tableName, list);
  }
  return columns;
}

/**
 * Creates the Safe Schema if needed, drops and replaces views, then grants the Agent User SELECT on
 * it. Views take the admin account as their definer, never an explicit one (ADR 0001).
 */
export async function applySafeSchema(
  admin: Connection,
  target: AgentTarget,
  { replace, drop }: SafeSchemaChanges,
): Promise<void> {
  const safe = quoteId(target.safeSchema);
  const database = quoteId(target.database);
  await admin.query(`CREATE DATABASE IF NOT EXISTS ${safe}`);
  // One connection runs these one at a time; dropped views are never among the replaced ones.
  await Promise.all([
    ...drop.map((view) => admin.query(`DROP VIEW IF EXISTS ${safe}.${quoteId(view)}`)),
    ...Array.from(replace, ([table, columns]: TableEntry) =>
      admin.query(
        `CREATE OR REPLACE VIEW ${safe}.${quoteId(table)} AS SELECT ${columns.map((column) => quoteId(column)).join(", ")} FROM ${database}.${quoteId(table)}`,
      ),
    ),
  ]);
  await grantSelect(admin, target.safeSchema, target.agentUser);
}

/** Revokes the Safe Schema grant first, since dropping a schema leaves its grants in place. */
export async function dropSafeSchema(admin: Connection, target: AgentTarget): Promise<void> {
  await unlessNonexistingGrant(() => revokeSelect(admin, target.safeSchema, target.agentUser));
  await admin.query(`DROP DATABASE IF EXISTS ${quoteId(target.safeSchema)}`);
}
