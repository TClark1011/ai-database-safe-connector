import type { AgentTarget } from "@ai-database-safety-experiment/core";
import type { Connection } from "mysql2/promise";
import { grantSelect, revokeSelect } from "#/grants";

export async function createAgentUser(
  admin: Connection,
  agentUser: string,
  password: string,
): Promise<void> {
  await admin.query("CREATE USER ?@'%' IDENTIFIED BY ?", [agentUser, password]);
}

export async function setAgentUserPassword(
  admin: Connection,
  agentUser: string,
  password: string,
): Promise<void> {
  await admin.query("ALTER USER ?@'%' IDENTIFIED BY ?", [agentUser, password]);
}

/** Grants `SELECT ON <database>.*`, and nothing else (ADR 0009). */
export async function grantUnrestricted(admin: Connection, target: AgentTarget): Promise<void> {
  await grantSelect(admin, target.database, target.agentUser);
}

export async function revokeUnrestricted(admin: Connection, target: AgentTarget): Promise<void> {
  await revokeSelect(admin, target.database, target.agentUser);
}
