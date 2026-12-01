import type { Connection } from "mysql2/promise";
import { quoteId } from "#/connection";

const nonexistingGrantErrno = 1141;

/** `_` and `%` are wildcards in a grant's database name, so escape them to match only this one. */
export function grantDatabase(database: string): string {
  return quoteId(database.replaceAll(/[\\_%]/gu, String.raw`\$&`));
}

/** The grantee as `SHOW GRANTS` writes it. */
export function grantee(agentUser: string): string {
  return `${quoteId(agentUser)}@\`%\``;
}

/** Runs `statement`, resolving null instead when the user or grant it names doesn't exist. */
export async function unlessNonexistingGrant<T>(statement: () => Promise<T>): Promise<T | null> {
  try {
    return await statement();
  } catch (error) {
    if (error instanceof Error && "errno" in error && error.errno === nonexistingGrantErrno) {
      return null;
    }
    throw error;
  }
}

/** Grants the Agent User SELECT on every table in `database`, and nothing else. */
export async function grantSelect(
  admin: Connection,
  database: string,
  agentUser: string,
): Promise<void> {
  await admin.query(`GRANT SELECT ON ${grantDatabase(database)}.* TO ?@'%'`, [agentUser]);
}

export async function revokeSelect(
  admin: Connection,
  database: string,
  agentUser: string,
): Promise<void> {
  await admin.query(`REVOKE SELECT ON ${grantDatabase(database)}.* FROM ?@'%'`, [agentUser]);
}
