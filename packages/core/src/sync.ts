import { randomBytes } from "node:crypto";
import {
  appliedFullColumns,
  narrowColumns,
  restrictedWideningPrompt,
  safeSchemaChanges,
  viewsAfterApplying,
  wideningColumns,
} from "#/access-diff";
import {
  type AdminCredentials,
  type CredentialStore,
  readAgentCredentials,
  writeAgentCredentials,
} from "#/credential-store";
import type {
  AdminSession,
  AgentTarget,
  AppliedState,
  DatabaseAdapter,
  ServerSettings,
} from "#/database-adapter";
import { type ColumnAllowlistConfig, resolveFullColumns } from "#/desired-access";
import { AppError, errorMessage } from "#/errors";

/** The human's answer to a Widening Change prompt, or that they haven't been asked yet. */
export type Approval = "approved" | "declined" | "unanswered";

export interface SyncInput {
  readonly environment: string;
  /** Whether the Environment is an Unrestricted Environment. */
  readonly unrestricted: boolean;
  /** The Column Allowlist, applied when the Environment is restricted. */
  readonly allowlist: ColumnAllowlistConfig;
  readonly server: ServerSettings;
  readonly adminCredentials: AdminCredentials;
  readonly target: AgentTarget;
  readonly credentialStore: CredentialStore;
  /** Looks up the human's answer to the prompt with this text. */
  readonly approvalFor: (prompt: string) => Approval;
}

export type SyncOutcome =
  | { readonly kind: "synced"; readonly notes: readonly string[] }
  | { readonly kind: "needs-approval"; readonly prompt: string };

function generatePassword(): string {
  return randomBytes(24).toString("base64url");
}

/** Wraps a Sync error, replacing the Admin username in MySQL's `'user'@'host'` form. */
function syncFailed(error: unknown, adminUser: string): AppError {
  const redact = (text: string): string => text.replaceAll(`'${adminUser}'@`, "'<redacted>'@");
  if (error instanceof AppError) {
    const message = redact(error.message);
    return message === error.message
      ? error
      : new AppError(error.code, message, error.nextStep, { cause: error.cause });
  }
  const message = redact(errorMessage(error));
  return new AppError(
    "SYNC_FAILED",
    `Sync failed: ${message}`,
    "Check the server is reachable and the Admin Credentials have the privileges Sync needs (run `setup`), then query again.",
    { cause: error },
  );
}

/** Creates the Agent User, or gives an existing one a new password, and stores the password. */
async function setUpAgentPassword(
  session: AdminSession,
  input: SyncInput,
  userExists: boolean,
): Promise<void> {
  const password = generatePassword();
  await (userExists
    ? session.setAgentUserPassword(input.target.agentUser, password)
    : session.createAgentUser(input.target.agentUser, password));
  await writeAgentCredentials(input.credentialStore, input.server, input.target.agentUser, {
    password,
    database: input.target.database,
    tls: input.server.tls,
  });
}

/**
 * Creates the Agent User, or replaces a lost agent entry, without approval since exposure is
 * unchanged (ADR 0013).
 */
async function ensureAgentUser(
  session: AdminSession,
  input: SyncInput,
  userExists: boolean,
): Promise<void> {
  const { credentialStore, server, target } = input;
  if (userExists && (await readAgentCredentials(credentialStore, server, target.agentUser))) {
    return;
  }
  await setUpAgentPassword(session, input, userExists);
}

function declinedNote({ environment }: SyncInput): string {
  return `The widening for the Environment "${environment}" was declined, so its access stays at the applied level.`;
}

/** Asks for approval of `prompt`, running `apply` only once the human approves it. */
async function widen(
  input: SyncInput,
  prompt: string,
  apply: () => Promise<void>,
): Promise<SyncOutcome> {
  const approval = input.approvalFor(prompt);
  if (approval === "unanswered") {
    return { kind: "needs-approval", prompt };
  }
  if (approval === "declined") {
    return { kind: "synced", notes: [declinedNote(input)] };
  }
  await apply();
  return { kind: "synced", notes: [] };
}

function unrestrictedPrompt({ environment, target, server }: SyncInput): string {
  return (
    `Approve a Widening Change for the Environment "${environment}"?\n\n` +
    `The agent will be able to read every column of every table in the database ` +
    `"${target.database}" on ${server.host}:${server.port}.`
  );
}

async function syncUnrestrictedEnvironment(
  session: AdminSession,
  input: SyncInput,
  applied: AppliedState,
): Promise<SyncOutcome> {
  if (applied.unrestrictedGrant) {
    await ensureAgentUser(session, input, true);
    if (applied.views !== null || applied.safeSchemaGrant) {
      await session.dropSafeSchema(input.target);
    }
    return { kind: "synced", notes: [] };
  }
  return widen(input, unrestrictedPrompt(input), async () => {
    // A new password even for an existing user, so only this keychain entry can log in.
    await setUpAgentPassword(session, input, applied.userExists);
    await session.grantUnrestricted(input.target);
    await session.dropSafeSchema(input.target);
  });
}

/**
 * Narrows first and at once, failing closed: the database grant is revoked before the Safe Schema
 * is built (ADR 0009). Then asks once for every widening column (ADR 0011).
 */
async function syncRestrictedEnvironment(
  session: AdminSession,
  input: SyncInput,
  applied: AppliedState,
): Promise<SyncOutcome> {
  const { target } = input;
  await ensureAgentUser(session, input, applied.userExists);
  if (applied.unrestrictedGrant) {
    await session.revokeUnrestricted(target);
  }

  const tableColumns = await session.readTableColumns(target.database);
  const desired = resolveFullColumns(input.allowlist, tableColumns);
  const narrowed = narrowColumns(desired, appliedFullColumns(applied, tableColumns));
  const changes = safeSchemaChanges(narrowed, applied.views ?? []);
  const upToDate =
    applied.safeSchemaGrant &&
    applied.views !== null &&
    changes.replace.size === 0 &&
    changes.drop.length === 0;
  if (!upToDate) {
    await session.applySafeSchema(target, changes);
  }

  const widening = wideningColumns(desired, narrowed);
  if (widening.size === 0) {
    return { kind: "synced", notes: [] };
  }
  const prompt = restrictedWideningPrompt(
    { environment: input.environment, database: target.database, server: input.server },
    widening,
  );
  return widen(input, prompt, () =>
    session.applySafeSchema(target, safeSchemaChanges(desired, viewsAfterApplying(narrowed))),
  );
}

async function syncInSession(session: AdminSession, input: SyncInput): Promise<SyncOutcome> {
  const applied = await session.readAppliedAccess(input.target);
  return input.unrestricted
    ? syncUnrestrictedEnvironment(session, input, applied)
    : syncRestrictedEnvironment(session, input, applied);
}

/**
 * Brings an Environment's Agent User and Safe Schema in line with the Project Config. Narrowing
 * Changes apply at once; a Widening Change applies only once `approvalFor` says the human approved
 * this exact prompt.
 */
export async function sync(adapter: DatabaseAdapter, input: SyncInput): Promise<SyncOutcome> {
  const adminUser = input.adminCredentials.user;
  let session;
  try {
    session = await adapter.openAdminSession({ ...input.server, ...input.adminCredentials });
  } catch (error) {
    throw syncFailed(error, adminUser);
  }

  try {
    return await syncInSession(session, input);
  } catch (error) {
    throw syncFailed(error, adminUser);
  } finally {
    await session.close();
  }
}
