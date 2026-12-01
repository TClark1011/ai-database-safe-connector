import {
  type AgentTarget,
  type Approval,
  type ColumnAllowlistConfig,
  type CredentialStore,
  type DatabaseAdapter,
  type SyncOutcome,
  readAgentCredentials,
  sync,
} from "@ai-database-safety-experiment/core";
import { type TestMysql, useTestMysql } from "@ai-database-safety-experiment/testing";
import mysql from "mysql2/promise";
import { mysqlAdapter } from "#/index";
import { type CollectedRows, queryRows } from "#/query-rows.test-support";

export interface SyncFixture {
  readonly test: TestMysql;
  readonly target: AgentTarget;
  readonly store: CredentialStore;
  readonly server: { readonly host: string; readonly port: number; readonly tls: "off" };
}

function memoryStore(): CredentialStore {
  const entries = new Map<string, string>();
  return {
    get: (key) => Promise.resolve(entries.get(key) ?? null),
    set: (key, value) => {
      entries.set(key, value);
      return Promise.resolve();
    },
  };
}

/** A database with `users (id, password_hash)` and `orders (id)`, and an Agent User to sync. */
export async function setUpSync(): Promise<SyncFixture> {
  const test = await useTestMysql();
  const database = `${test.prefix}_app`;
  const agentUser = `${test.prefix}_agent_dev`;
  const db = mysql.escapeId(database);
  await test.admin.query(`CREATE DATABASE ${db}`);
  await test.admin.query(`CREATE TABLE ${db}.users (id INT, password_hash VARCHAR(20))`);
  await test.admin.query(`INSERT INTO ${db}.users VALUES (1, 'abc')`);
  await test.admin.query(`CREATE TABLE ${db}.orders (id INT)`);
  await test.admin.query(`INSERT INTO ${db}.orders VALUES (10)`);
  return {
    test,
    target: { database, agentUser, safeSchema: agentUser },
    store: memoryStore(),
    server: { host: test.server.host, port: test.server.port, tls: "off" },
  };
}

export interface Access {
  readonly unrestricted: boolean;
  readonly allowlist: ColumnAllowlistConfig;
}

export function restricted(columnAllowlist: ColumnAllowlistConfig["columnAllowlist"]): Access {
  return { unrestricted: false, allowlist: { columnAllowlist, globalColumnAllowlist: {} } };
}

export const unrestricted: Access = { ...restricted({}), unrestricted: true };

export const onlyUsersId = restricted({ users: { id: "full" } });

/** What the Agent User reads from the Safe Schema under `onlyUsersId`. */
export const usersIdRows = { columns: ["id"], rows: [["1"]] };

export interface Run {
  readonly outcome: SyncOutcome;
  /** The prompts the human was asked about. */
  readonly prompts: readonly string[];
}

/** Runs Sync for the Environment `dev`, answering every prompt with `answer`. */
export async function runSync(
  fixture: SyncFixture,
  access: Access,
  answer: Approval,
  adapter: DatabaseAdapter = mysqlAdapter,
): Promise<Run> {
  const prompts: string[] = [];
  const outcome = await sync(adapter, {
    environment: "dev",
    ...access,
    server: fixture.server,
    adminCredentials: { user: "root", password: fixture.test.server.rootPassword },
    target: fixture.target,
    credentialStore: fixture.store,
    approvalFor: (prompt) => {
      prompts.push(prompt);
      return answer;
    },
  });
  return { outcome, prompts };
}

/** Queries as the Agent User, on the Safe Schema unless `database` says otherwise. */
export async function queryAsAgent(
  fixture: SyncFixture,
  sql: string,
  database = fixture.target.safeSchema,
): Promise<CollectedRows> {
  const agent = await readAgentCredentials(fixture.store, fixture.server, fixture.target.agentUser);
  if (agent === null) {
    throw new Error("No agent entry");
  }
  return queryRows(
    { ...fixture.server, user: fixture.target.agentUser, password: agent.password, database },
    sql,
  );
}
