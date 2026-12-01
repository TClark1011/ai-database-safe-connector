import type {
  AdminSession,
  AgentTarget,
  ConnectionSettings,
} from "@ai-database-safety-experiment/core";
import { type TestMysql, useTestMysql } from "@ai-database-safety-experiment/testing";
import mysql from "mysql2/promise";
import { describe, expect, it, onTestFinished } from "vitest";
import { mysqlAdapter } from "#/index";
import { queryRows } from "#/query-rows.test-support";

const password = "agent-password-1";

interface Fixture {
  readonly test: TestMysql;
  readonly session: AdminSession;
  readonly target: AgentTarget;
  readonly agent: ConnectionSettings;
}

/** A database with `users` and `orders`, and a Safe Schema exposing `users.id` and `orders.*`. */
async function setUp(): Promise<Fixture> {
  const test = await useTestMysql();
  const database = `${test.prefix}_app`;
  const agentUser = `${test.prefix}_agent_dev`;
  const db = mysql.escapeId(database);
  await test.admin.query(`CREATE DATABASE ${db}`);
  await test.admin.query(`CREATE TABLE ${db}.users (id INT, password_hash VARCHAR(20))`);
  await test.admin.query(`INSERT INTO ${db}.users VALUES (1, 'abc'), (2, 'xyz')`);
  await test.admin.query(`CREATE TABLE ${db}.orders (id INT, user_id INT)`);
  await test.admin.query(`INSERT INTO ${db}.orders VALUES (10, 1)`);
  await test.admin.query(`CREATE VIEW ${db}.user_emails AS SELECT id FROM ${db}.users`);

  const server = { host: test.server.host, port: test.server.port, tls: "off" } as const;
  const session = await mysqlAdapter.openAdminSession({
    ...server,
    user: "root",
    password: test.server.rootPassword,
  });
  onTestFinished(async () => {
    await session.close();
  });
  const target = { database, agentUser, safeSchema: agentUser };
  await session.createAgentUser(agentUser, password);
  await session.applySafeSchema(target, {
    replace: new Map([
      ["users", ["id"]],
      ["orders", ["id", "user_id"]],
    ]),
    drop: [],
  });
  return {
    test,
    session,
    target,
    agent: { ...server, user: agentUser, password, database: target.safeSchema },
  };
}

describe("a Safe Schema", () => {
  it("lets the Agent User read its views", async () => {
    const { agent } = await setUp();

    await expect(
      queryRows(
        agent,
        "SELECT u.id, o.id AS order_id FROM users u JOIN orders o ON o.user_id = u.id",
      ),
    ).resolves.toEqual({ columns: ["id", "order_id"], rows: [["1", "10"]] });
  });

  it.each([
    ["SELECT", "SELECT password_hash FROM users"],
    ["WHERE", "SELECT id FROM users WHERE password_hash LIKE 'a%'"],
    ["ORDER BY", "SELECT id FROM users ORDER BY password_hash"],
    ["JOIN", "SELECT o.id FROM orders o JOIN users u ON u.password_hash = 'abc'"],
    ["UNION", "SELECT id FROM users UNION SELECT password_hash FROM users"],
  ])("hides columns off the target from %s", async (_case, sql) => {
    const { agent } = await setUp();

    await expect(queryRows(agent, sql)).rejects.toThrow(/Unknown column '(u\.)?password_hash'/u);
  });

  it.each([
    ["the real table", (db: string) => `SELECT password_hash FROM ${db}.users`],
    ["the database's own view", (db: string) => `SELECT id FROM ${db}.user_emails`],
  ])("keeps the Agent User out of %s", async (_case, sql) => {
    const { agent, target } = await setUp();

    await expect(queryRows(agent, sql(mysql.escapeId(target.database)))).rejects.toMatchObject({
      code: "QUERY_FAILED",
    });
  });
});

describe("changing a Safe Schema", () => {
  it("drops and replaces views", async () => {
    const { session, target, agent } = await setUp();

    await session.applySafeSchema(target, {
      replace: new Map([["users", ["id", "password_hash"]]]),
      drop: ["orders"],
    });

    await expect(queryRows(agent, "SELECT * FROM users ORDER BY id")).resolves.toEqual({
      columns: ["id", "password_hash"],
      rows: [
        ["1", "abc"],
        ["2", "xyz"],
      ],
    });
    await expect(queryRows(agent, "SELECT id FROM orders")).rejects.toThrow(/doesn't exist/u);
  });

  it("revokes and drops the Safe Schema", async () => {
    const { session, target } = await setUp();

    await session.dropSafeSchema(target);

    await expect(session.readAppliedAccess(target)).resolves.toMatchObject({
      safeSchemaGrant: false,
      views: null,
    });
  });

  it("reads only base-table columns from the database", async () => {
    const { session, target } = await setUp();

    await expect(session.readTableColumns(target.database)).resolves.toEqual(
      new Map([
        ["orders", ["id", "user_id"]],
        ["users", ["id", "password_hash"]],
      ]),
    );
  });
});
