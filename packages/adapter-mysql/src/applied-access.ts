import {
  type AgentTarget,
  AppError,
  type AppliedState,
  type AppliedView,
} from "@ai-database-safety-experiment/core";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { grantDatabase, grantee, unlessNonexistingGrant } from "#/grants";
import { classifyView } from "#/view-definition";

// Each row's fields apart, so callbacks can take them as readonly parameters.
interface Name {
  readonly name: string;
}

interface View {
  readonly name: string;
  readonly definition: string;
  /** Whether the view has the admin account as definer and definer security. */
  readonly ownedBySync: boolean;
}

interface ViewSource {
  readonly view: string;
  readonly source: string;
}

interface NameRow extends RowDataPacket, Name {}
interface ViewRow extends RowDataPacket, View {}
interface ViewSourceRow extends RowDataPacket, ViewSource {}

function foreignObjects(target: AgentTarget, found: string): AppError {
  return new AppError(
    "SYNC_FOREIGN_OBJECTS",
    `Sync stopped without changing anything: ${found}. Sync never creates these for the Agent User ${target.agentUser}, so they may belong to another project or person on this server.`,
    `Find out who made them. If nobody needs them, drop the user ${target.agentUser}@'%' and the schema ${target.safeSchema} with your Admin Credentials, then query again.`,
  );
}

/** Reads the Agent User's grants, or null when the user doesn't exist. */
function readGrants(admin: Connection, agentUser: string): Promise<string[] | null> {
  return unlessNonexistingGrant(async () => {
    const [rows] = await admin.query<RowDataPacket[]>("SHOW GRANTS FOR ?@'%'", [agentUser]);
    return rows.map((row) => String(Object.values(row)[0]));
  });
}

function classifyGrants(
  grants: readonly string[],
  target: AgentTarget,
): Pick<AppliedState, "unrestrictedGrant" | "safeSchemaGrant"> {
  const to = grantee(target.agentUser);
  const usage = `GRANT USAGE ON *.* TO ${to}`;
  const unrestricted = `GRANT SELECT ON ${grantDatabase(target.database)}.* TO ${to}`;
  const safeSchema = `GRANT SELECT ON ${grantDatabase(target.safeSchema)}.* TO ${to}`;
  const unexpected = grants.filter(
    (grant) => grant !== usage && grant !== unrestricted && grant !== safeSchema,
  );
  if (unexpected.length > 0) {
    throw foreignObjects(target, `the Agent User has the grants ${unexpected.join("; ")}`);
  }
  return {
    unrestrictedGrant: grants.includes(unrestricted),
    safeSchemaGrant: grants.includes(safeSchema),
  };
}

async function safeSchemaExists(admin: Connection, safeSchema: string): Promise<boolean> {
  const [rows] = await admin.query<NameRow[]>(
    "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
    [safeSchema],
  );
  return rows.some((row: Name) => row.name === safeSchema);
}

/** Fails on anything in the Safe Schema other than views: tables, routines and events. */
async function checkOnlyViews(admin: Connection, target: AgentTarget): Promise<void> {
  const [rows] = await admin.query<NameRow[]>(
    `SELECT TABLE_NAME AS name FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE <> 'VIEW'
     UNION ALL
     SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?
     UNION ALL
     SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?`,
    [target.safeSchema, target.safeSchema, target.safeSchema],
  );
  if (rows.length > 0) {
    const names = rows.map((row: Name) => row.name).join(", ");
    throw foreignObjects(target, `the Safe Schema ${target.safeSchema} holds ${names}`);
  }
}

/**
 * Fails on a view whose sources Sync can't read: one with no table usage, which Sync never
 * creates, or whose definition the Admin account can't see.
 */
async function checkViewSourcesReadable(admin: Connection, target: AgentTarget): Promise<void> {
  const [rows] = await admin.query<NameRow[]>(
    `SELECT v.TABLE_NAME AS name FROM information_schema.VIEWS v
       WHERE v.TABLE_SCHEMA = ?
         AND (v.VIEW_DEFINITION = '' OR NOT EXISTS (
           SELECT 1 FROM information_schema.VIEW_TABLE_USAGE u
             WHERE u.VIEW_SCHEMA = v.TABLE_SCHEMA AND u.VIEW_NAME = v.TABLE_NAME))`,
    [target.safeSchema],
  );
  if (rows.length > 0) {
    const names = rows.map((row: Name) => row.name).join(", ");
    throw foreignObjects(target, `the Safe Schema has views whose sources can't be read: ${names}`);
  }
}

/** Fails on a view that reads tables, views or routines outside the Environment's database. */
async function checkViewSources(admin: Connection, target: AgentTarget): Promise<void> {
  const [rows] = await admin.query<ViewSourceRow[]>(
    `SELECT VIEW_NAME AS view, TABLE_SCHEMA AS source FROM information_schema.VIEW_TABLE_USAGE
       WHERE VIEW_SCHEMA = ?
     UNION ALL
     SELECT TABLE_NAME, SPECIFIC_SCHEMA FROM information_schema.VIEW_ROUTINE_USAGE
       WHERE TABLE_SCHEMA = ?`,
    [target.safeSchema, target.safeSchema],
  );
  const foreign = rows.filter((row: ViewSource) => row.source !== target.database);
  if (foreign.length > 0) {
    const views = foreign.map((row: ViewSource) => `${row.view} (reads ${row.source})`).join(", ");
    throw foreignObjects(target, `the Safe Schema has views reading other schemas: ${views}`);
  }
}

/**
 * Reads each view's Full Columns from its definition. A view whose definer isn't the admin account,
 * or that runs with invoker security, keeps its columns but isn't exact, so Sync rebuilds it without
 * approval since exposure is unchanged (ADR 0001).
 */
async function readViews(admin: Connection, target: AgentTarget): Promise<AppliedView[]> {
  const [rows] = await admin.query<ViewRow[]>({
    sql: `SELECT TABLE_NAME AS name, VIEW_DEFINITION AS definition,
            DEFINER = CURRENT_USER() AND SECURITY_TYPE = 'DEFINER' AS ownedBySync
          FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
    values: [target.safeSchema],
    // MySQL returns the comparison as 0 or 1.
    typeCast: (field, next) => (field.name === "ownedBySync" ? field.string() === "1" : next()),
  });
  return rows.map((row: View) => {
    const { name, fullColumns, exact } = classifyView(row.name, row.definition, target.database);
    return { name, fullColumns, exact: exact && row.ownedBySync };
  });
}

/**
 * Reads the Agent User's Applied Access from its grants and Safe Schema (ADR 0011), after checking
 * that nothing there is foreign to Sync (ADR 0010).
 */
export async function readAppliedAccess(
  admin: Connection,
  target: AgentTarget,
): Promise<AppliedState> {
  const grants = await readGrants(admin, target.agentUser);
  const { unrestrictedGrant, safeSchemaGrant } =
    grants === null
      ? { unrestrictedGrant: false, safeSchemaGrant: false }
      : classifyGrants(grants, target);

  let views: AppliedView[] | null = null;
  if (await safeSchemaExists(admin, target.safeSchema)) {
    await checkOnlyViews(admin, target);
    await checkViewSourcesReadable(admin, target);
    await checkViewSources(admin, target);
    views = await readViews(admin, target);
  }
  return { userExists: grants !== null, unrestrictedGrant, safeSchemaGrant, views };
}
