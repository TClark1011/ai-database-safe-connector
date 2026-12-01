import type { CsvValue } from "#/csv";
import type { TlsMode } from "#/project-config";

export interface ServerAddress {
  readonly host: string;
  readonly port: number;
}

/** Where and how to reach a server, without an account. */
export interface ServerSettings extends ServerAddress {
  readonly tls: TlsMode;
  /** PEM contents of a private CA, for `verify`. */
  readonly tlsCa?: string;
}

export interface ConnectionSettings extends ServerSettings {
  readonly user: string;
  readonly password: string;
  /** The connection's default database. */
  readonly database?: string;
}

/** Column names per table, in the table's column order. */
export type TableColumns = ReadonlyMap<string, readonly string[]>;

/** One table of a `TableColumns`. */
export type TableEntry = readonly [table: string, columns: readonly string[]];

/** One developer's Agent User, the database it reads in one Environment, and its Safe Schema. */
export interface AgentTarget {
  readonly database: string;
  readonly agentUser: string;
  readonly safeSchema: string;
}

/** The changes that bring the Safe Schema to a target: views to create or replace, and to drop. */
export interface SafeSchemaChanges {
  readonly replace: TableColumns;
  readonly drop: readonly string[];
}

/** One view in the Safe Schema, as Sync reads it back. */
export interface AppliedView {
  readonly name: string;
  /** Columns that are bare references to the same-named table's columns: Full Columns. */
  readonly fullColumns: readonly string[];
  /**
   * Whether the view is exactly as Sync writes it: only Full Columns, the admin account as definer,
   * and definer security. False when Sync can't read the view.
   */
  readonly exact: boolean;
}

/** The Agent User's Applied Access, read from the database. */
export interface AppliedState {
  readonly userExists: boolean;
  /** Whether the Agent User may read the whole database (ADR 0009). */
  readonly unrestrictedGrant: boolean;
  /** Whether the Agent User may read the Safe Schema. */
  readonly safeSchemaGrant: boolean;
  /** The Safe Schema's views, or null when the Safe Schema doesn't exist. */
  readonly views: readonly AppliedView[] | null;
}

/** One row as read from the server: its raw size, and its values in text form on demand. */
export interface RawRow {
  /** Total bytes of the row's values as the server sent them. */
  readonly rawBytes: number;
  decode(): readonly CsvValue[];
}

/** Receives a query's result as it streams in. */
export interface RowSink {
  /** Called once, before any row, when the statement returns a result set. */
  columns(names: readonly string[]): void;
  /** Takes one row. Returns false when the row is dropped because the result is full: stop reading. */
  row(row: RawRow): boolean;
}

export interface QueryRequest {
  /** One SQL statement. */
  readonly sql: string;
  /** Server-side time limit, enforced by a watchdog even when the SQL overrides it. */
  readonly timeLimitSeconds: number;
  /** Receives the result as it streams in; reading stops when it declines a row. */
  readonly sink: RowSink;
}

/** Sync's statements, run on one Admin connection. */
export interface AdminSession {
  /**
   * Reads the Agent User's Applied Access from the database. Fails with `SYNC_FOREIGN_OBJECTS`,
   * before anything changes, on grants or Safe Schema contents Sync never creates (ADR 0010).
   */
  readAppliedAccess(target: AgentTarget): Promise<AppliedState>;
  /** Reads the columns of the database's base tables, leaving out its views (ADR 0011). */
  readTableColumns(database: string): Promise<TableColumns>;
  createAgentUser(agentUser: string, password: string): Promise<void>;
  setAgentUserPassword(agentUser: string, password: string): Promise<void>;
  /** Grants read access to every table in the target's database, and nothing else. */
  grantUnrestricted(target: AgentTarget): Promise<void>;
  revokeUnrestricted(target: AgentTarget): Promise<void>;
  /**
   * Creates the Safe Schema if needed, applies the view changes, and grants the Agent User read
   * access to the Safe Schema.
   */
  applySafeSchema(target: AgentTarget, changes: SafeSchemaChanges): Promise<void>;
  /** Revokes the Agent User's access to the Safe Schema, then drops it if it exists. */
  dropSafeSchema(target: AgentTarget): Promise<void>;
  /** Closes the connection, never throwing. */
  close(): Promise<void>;
}

/** The engine-specific half of Sync and query execution (one per database engine). */
export interface DatabaseAdapter {
  openAdminSession(settings: ConnectionSettings): Promise<AdminSession>;
  /**
   * Runs one statement as the Agent User, giving every value in its text form, failing with
   * `QUERY_FAILED` or `QUERY_TIMED_OUT`.
   */
  runReadOnlyQuery(settings: ConnectionSettings, request: QueryRequest): Promise<void>;
}
