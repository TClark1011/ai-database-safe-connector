import type { AdminSession, AgentTarget } from "@ai-database-safety-experiment/core";
import {
  type MysqlVersion,
  type TestMysql,
  mysqlVersions,
  useTestMysql,
} from "@ai-database-safety-experiment/testing";
import mysql from "mysql2/promise";
import { describe, expect, it, onTestFinished } from "vitest";
import { mysqlAdapter } from "#/index";

interface Fixture {
  readonly test: TestMysql;
  readonly session: AdminSession;
  readonly target: AgentTarget;
}

async function setUp(version: MysqlVersion): Promise<Fixture> {
  const test = await useTestMysql(version);
  const database = `${test.prefix}_app`;
  const agentUser = `${test.prefix}_agent_dev`;
  const db = mysql.escapeId(database);
  await test.admin.query(`CREATE DATABASE ${db}`);
  await test.admin.query(`CREATE TABLE ${db}.users (id INT, email TEXT, password_hash TEXT)`);
  await test.admin.query(`CREATE TABLE ${db}.orders (id INT, user_id INT)`);
  const session = await mysqlAdapter.openAdminSession({
    host: test.server.host,
    port: test.server.port,
    tls: "off",
    user: "root",
    password: test.server.rootPassword,
  });
  onTestFinished(async () => {
    await session.close();
  });
  await session.createAgentUser(agentUser, "agent-password-1");
  return { test, session, target: { database, agentUser, safeSchema: agentUser } };
}

/**
 * Creates a view in the Safe Schema by hand, as something other than Sync would, with optional
 * view characteristics such as `SQL SECURITY INVOKER`.
 */
async function createView(
  { test, target }: Fixture,
  name: string,
  select: (db: string) => string,
  characteristics = "",
): Promise<void> {
  const safe = mysql.escapeId(target.safeSchema);
  await test.admin.query(`CREATE DATABASE IF NOT EXISTS ${safe}`);
  await test.admin.query(
    `CREATE ${characteristics} VIEW ${safe}.${mysql.escapeId(name)} AS ${select(mysql.escapeId(target.database))}`,
  );
}

describe.each(mysqlVersions)("readAppliedAccess on MySQL %s", (version) => {
  it("reads Sync's own views as Full Columns", async () => {
    const fixture = await setUp(version);
    await fixture.session.applySafeSchema(fixture.target, {
      replace: new Map([["users", ["id", "email"]]]),
      drop: [],
    });

    await expect(fixture.session.readAppliedAccess(fixture.target)).resolves.toEqual({
      userExists: true,
      unrestrictedGrant: false,
      safeSchemaGrant: true,
      views: [{ name: "users", fullColumns: ["id", "email"], exact: true }],
    });
  });

  it.each([
    ["an expression", (db: string) => `SELECT id, CONCAT(email, '') AS email FROM ${db}.users`],
    ["a renamed column", (db: string) => `SELECT password_hash AS email FROM ${db}.users`],
    ["another table", (db: string) => `SELECT id FROM ${db}.orders`],
    [
      "a join",
      (db: string) => `SELECT u.id FROM ${db}.users u JOIN ${db}.orders o ON o.user_id = u.id`,
    ],
    ["a filter", (db: string) => `SELECT id FROM ${db}.users WHERE password_hash LIKE 'a%'`],
  ])("reads a view with %s as hidden", async (_case, select) => {
    const fixture = await setUp(version);
    await createView(fixture, "users", select);

    const applied = await fixture.session.readAppliedAccess(fixture.target);

    expect(applied.views).toEqual([{ name: "users", fullColumns: [], exact: false }]);
  });

  it("reads a Safe Schema that doesn't exist as no views", async () => {
    const fixture = await setUp(version);

    await expect(fixture.session.readAppliedAccess(fixture.target)).resolves.toEqual({
      userExists: true,
      unrestrictedGrant: false,
      safeSchemaGrant: false,
      views: null,
    });
  });
});

describe.each(mysqlVersions)("readAppliedAccess of drifted views on MySQL %s", (version) => {
  it("keeps the Full Columns of a view with another definer, but marks it for rebuilding", async () => {
    const fixture = await setUp(version);
    const owner = `${fixture.test.prefix}_owner`;
    await fixture.test.admin.query("CREATE USER ?@'%'", [owner]);
    await createView(
      fixture,
      "users",
      (db) => `SELECT id FROM ${db}.users`,
      `DEFINER = ${mysql.escapeId(owner)}@'%'`,
    );

    const applied = await fixture.session.readAppliedAccess(fixture.target);

    expect(applied.views).toEqual([{ name: "users", fullColumns: ["id"], exact: false }]);
  });

  it("marks a view with invoker security for rebuilding", async () => {
    const fixture = await setUp(version);
    await createView(
      fixture,
      "users",
      (db) => `SELECT id FROM ${db}.users`,
      "SQL SECURITY INVOKER",
    );

    const applied = await fixture.session.readAppliedAccess(fixture.target);

    expect(applied.views).toEqual([{ name: "users", fullColumns: ["id"], exact: false }]);
  });
});

describe.each(mysqlVersions)("the ownership check on MySQL %s", (version) => {
  it("stops on grants Sync never gives", async () => {
    const fixture = await setUp(version);
    await fixture.test.admin.query(
      `GRANT INSERT ON ${mysql.escapeId(fixture.target.database)}.* TO ?@'%'`,
      [fixture.target.agentUser],
    );

    await expect(fixture.session.readAppliedAccess(fixture.target)).rejects.toMatchObject({
      code: "SYNC_FOREIGN_OBJECTS",
    });
  });

  it("stops on a view reading from another database", async () => {
    const fixture = await setUp(version);
    const other = `${fixture.test.prefix}_other`;
    await fixture.test.admin.query(`CREATE DATABASE ${mysql.escapeId(other)}`);
    await fixture.test.admin.query(`CREATE TABLE ${mysql.escapeId(other)}.users (id INT)`);
    await createView(fixture, "users", () => `SELECT id FROM ${mysql.escapeId(other)}.users`);

    await expect(fixture.session.readAppliedAccess(fixture.target)).rejects.toMatchObject({
      code: "SYNC_FOREIGN_OBJECTS",
    });
  });
});

describe.each(mysqlVersions)(
  "the ownership check of unreadable views and non-views on MySQL %s",
  (version) => {
    it("stops on a view whose sources it can't read", async () => {
      const fixture = await setUp(version);
      await createView(fixture, "users", () => "SELECT 1 AS id");

      await expect(fixture.session.readAppliedAccess(fixture.target)).rejects.toMatchObject({
        code: "SYNC_FOREIGN_OBJECTS",
      });
    });

    it("doesn't count Sync's view of a dropped table as foreign", async () => {
      const fixture = await setUp(version);
      await fixture.session.applySafeSchema(fixture.target, {
        replace: new Map([["orders", ["id"]]]),
        drop: [],
      });
      await fixture.test.admin.query(
        `DROP TABLE ${mysql.escapeId(fixture.target.database)}.orders`,
      );

      const applied = await fixture.session.readAppliedAccess(fixture.target);

      expect(applied.views?.map((view) => view.name)).toEqual(["orders"]);
    });

    it.each([
      ["a table", "CREATE TABLE {safe}.notes (id INT)"],
      ["a routine", "CREATE FUNCTION {safe}.one() RETURNS INT DETERMINISTIC RETURN 1"],
    ])("stops on %s in the Safe Schema", async (_case, statement) => {
      const fixture = await setUp(version);
      const safe = mysql.escapeId(fixture.target.safeSchema);
      await fixture.test.admin.query(`CREATE DATABASE ${safe}`);
      await fixture.test.admin.query(statement.replace("{safe}", safe));

      await expect(fixture.session.readAppliedAccess(fixture.target)).rejects.toMatchObject({
        code: "SYNC_FOREIGN_OBJECTS",
      });
    });
  },
);
