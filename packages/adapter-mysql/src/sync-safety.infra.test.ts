import type { AdminSession, DatabaseAdapter } from "@ai-database-safety-experiment/core";
import mysql from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { mysqlAdapter } from "#/index";
import {
  type SyncFixture,
  onlyUsersId,
  queryAsAgent,
  runSync,
  setUpSync,
  unrestricted,
  usersIdRows,
} from "#/sync.test-support";

interface DatabaseState {
  readonly users: readonly unknown[];
  readonly grants: readonly unknown[];
  readonly safeSchemaObjects: readonly unknown[];
}

/** The Agent User, its grants and the Safe Schema's objects, to compare before and after Sync. */
async function readDatabaseState({ test, target }: SyncFixture): Promise<DatabaseState> {
  const [users] = await test.admin.query("SELECT user FROM mysql.user WHERE user = ?", [
    target.agentUser,
  ]);
  const [grants] = await test.admin.query(
    "SELECT PRIVILEGE_TYPE, TABLE_SCHEMA FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = ? ORDER BY 1, 2",
    [`'${target.agentUser}'@'%'`],
  );
  const [safeSchemaObjects] = await test.admin.query(
    "SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY 1",
    [target.safeSchema],
  );
  return {
    users: [users].flat(),
    grants: [grants].flat(),
    safeSchemaObjects: [safeSchemaObjects].flat(),
  };
}

type Seed = (fixture: SyncFixture, safe: string, db: string) => Promise<unknown>;

const foreignSeeds: readonly (readonly [string, Seed])[] = [
  [
    "a grant Sync never gives",
    async ({ test, target }, _safe, db) => {
      await test.admin.query("CREATE USER ?@'%' IDENTIFIED BY 'pw'", [target.agentUser]);
      await test.admin.query(`GRANT INSERT ON ${db}.* TO ?@'%'`, [target.agentUser]);
    },
  ],
  [
    "a view reading another database",
    async ({ test }, safe) => {
      const other = mysql.escapeId(`${test.prefix}_other`);
      await test.admin.query(`CREATE DATABASE ${other}`);
      await test.admin.query(`CREATE TABLE ${other}.users (id INT)`);
      await test.admin.query(`CREATE DATABASE ${safe}`);
      await test.admin.query(`CREATE VIEW ${safe}.users AS SELECT id FROM ${other}.users`);
    },
  ],
  [
    "a table in the Safe Schema",
    async ({ test }, safe) => {
      await test.admin.query(`CREATE DATABASE ${safe}`);
      await test.admin.query(`CREATE TABLE ${safe}.notes (id INT)`);
    },
  ],
];

describe("sync ownership check", () => {
  it.each(foreignSeeds)("stops without changing anything on %s", async (_case, seed) => {
    const fixture = await setUpSync();
    const { safeSchema, database } = fixture.target;
    await seed(fixture, mysql.escapeId(safeSchema), mysql.escapeId(database));
    const before = await readDatabaseState(fixture);
    expect([...before.grants, ...before.safeSchemaObjects]).not.toEqual([]);

    await expect(runSync(fixture, onlyUsersId, "approved")).rejects.toMatchObject({
      code: "SYNC_FOREIGN_OBJECTS",
    });

    await expect(readDatabaseState(fixture)).resolves.toEqual(before);
  });
});

/** The MySQL adapter, with one Admin statement failing as if the server refused it. */
function adapterFailing(statement: "applySafeSchema" | "grantUnrestricted"): DatabaseAdapter {
  return {
    ...mysqlAdapter,
    openAdminSession: async (settings) => {
      const session: AdminSession = await mysqlAdapter.openAdminSession(settings);
      return { ...session, [statement]: () => Promise.reject(new Error("refused")) };
    },
  };
}

describe("sync switching modes when a statement fails", () => {
  it("leaves no database access when building the Safe Schema fails", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, unrestricted, "approved");

    await expect(
      runSync(fixture, onlyUsersId, "approved", adapterFailing("applySafeSchema")),
    ).rejects.toMatchObject({ code: "SYNC_FAILED" });

    await expect(
      queryAsAgent(fixture, "SELECT id FROM users", fixture.target.database),
    ).rejects.toMatchObject({ code: "QUERY_FAILED" });
  });

  it("stays restricted when granting the database fails", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, onlyUsersId, "approved");

    await expect(
      runSync(fixture, unrestricted, "approved", adapterFailing("grantUnrestricted")),
    ).rejects.toMatchObject({ code: "SYNC_FAILED" });

    await expect(
      queryAsAgent(fixture, "SELECT password_hash FROM users", fixture.target.database),
    ).rejects.toMatchObject({ code: "QUERY_FAILED" });
    await expect(queryAsAgent(fixture, "SELECT * FROM users")).resolves.toEqual(usersIdRows);
  });
});
