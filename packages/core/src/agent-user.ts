import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { AgentTarget } from "#/database-adapter";
import { AppError } from "#/errors";
import { projectConfigFileName } from "#/project-config";

/** The Agent User's name for one developer and Environment: `<h>_agent_<env>` (ADR 0010). */
export function agentUserName(gitEmail: string, environment: string): string {
  const hash = createHash("sha256").update(gitEmail.trim().toLowerCase()).digest("hex");
  return `${hash.slice(0, 8)}_agent_${environment}`;
}

/**
 * The Agent User, its Safe Schema and the database it reads in one Environment (ADR 0010). Refuses
 * a database named like the Safe Schema, since Sync drops the Safe Schema when unrestricted.
 */
export function agentTarget(gitEmail: string, environment: string, database: string): AgentTarget {
  const agentUser = agentUserName(gitEmail, environment);
  // Schema names are case-insensitive on some servers (`lower_case_table_names`).
  if (database.toLowerCase() === agentUser) {
    throw new AppError(
      "CONFIG_INVALID",
      `The Environment "${environment}" uses the database ${database}, which is named like its own Safe Schema.`,
      `Point the Environment at the real database in ${projectConfigFileName}.`,
    );
  }
  return { database, agentUser, safeSchema: agentUser };
}

/** Resolves an empty string when the key is unset, since git then exits non-zero. */
function gitConfigGlobal(key: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["config", "--global", key],
      (error: Readonly<Error> | null, stdout: string) => {
        resolve(error === null ? stdout.trim() : "");
      },
    );
  });
}

/**
 * Reads `user.email` from the global git config only, since the repository's config is writable
 * by the agent (ADR 0010).
 */
export async function readGlobalGitEmail(): Promise<string> {
  const email = await gitConfigGlobal("user.email");
  if (email === "") {
    throw new AppError(
      "GIT_EMAIL_MISSING",
      "No global git email is set, so the Agent User can't be named.",
      'Run `git config --global user.email "you@example.com"` in your own terminal.',
    );
  }
  return email;
}
