import { agentUserName } from "@ai-database-safety-experiment/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { startMcp } from "#/harness";
import { type Fixture, mcpOptions, setUp, writeConfig } from "#/unrestricted-fixture";

type ColumnAllowlist = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The fixture's database with a `users` table, its `dev` Environment made restricted. */
async function setUpRestricted(columnAllowlist: ColumnAllowlist): Promise<Fixture> {
  const fixture = await setUp();
  const { test, database, gitEmail } = fixture;
  await test.admin.query(
    `CREATE TABLE \`${database}\`.users (id INT, email VARCHAR(40), password_hash VARCHAR(40))`,
  );
  await test.admin.query(`INSERT INTO \`${database}\`.users VALUES (1, 'a@example.com', 'secret')`);
  // The Safe Schema is named from the git email rather than the test prefix, so drop it here.
  const safeSchema = agentUserName(gitEmail, "dev");
  onTestFinished(async () => {
    await test.admin.query(`DROP DATABASE IF EXISTS \`${safeSchema}\``);
  });
  await writeRestrictedConfig(fixture, columnAllowlist);
  return fixture;
}

async function writeRestrictedConfig(
  { test, database, projectDir }: Fixture,
  columnAllowlist: ColumnAllowlist,
): Promise<void> {
  await writeConfig(projectDir, {
    environments: {
      dev: { host: test.server.host, port: test.server.port, database, tls: "off" },
    },
    columnAllowlist,
    globalColumnAllowlist: { id: "full" },
  });
}

describe("query on a restricted Environment", () => {
  it("shows approved columns, hides the rest, and narrows without asking", async () => {
    const fixture = await setUpRestricted({ users: { email: "full" } });
    const mcp = await startMcp(mcpOptions(fixture));

    const approved = await mcp.query("dev", "SELECT * FROM users");

    expect(approved).toEqual({ isError: false, texts: ["id,email\n1,a@example.com\n"] });
    expect(mcp.elicitations.map((request) => request.message)).toEqual([
      expect.stringContaining("Full values:\n  users: email, id"),
    ]);

    const hidden = await mcp.query("dev", "SELECT id FROM users WHERE password_hash = 'secret'");

    expect(hidden.isError).toBe(true);
    expect(hidden.texts.join("\n")).toMatch(/^\[QUERY_FAILED\] Unknown column 'password_hash'/u);

    await writeRestrictedConfig(fixture, { users: {} });
    const narrowed = await mcp.query("dev", "SELECT * FROM users");

    expect(narrowed).toEqual({ isError: false, texts: ["id\n1\n"] });
    expect(mcp.elicitations).toHaveLength(1);
  });

  it("asks again when an allowlisted column is added to the database", async () => {
    const fixture = await setUpRestricted({ users: { nickname: "full" } });
    const mcp = await startMcp(mcpOptions(fixture));
    await mcp.query("dev", "SELECT id FROM users");

    await fixture.test.admin.query(
      `ALTER TABLE \`${fixture.database}\`.users ADD COLUMN nickname VARCHAR(20) DEFAULT 'al'`,
    );
    const result = await mcp.query("dev", "SELECT * FROM users");

    expect(result).toEqual({ isError: false, texts: ["id,nickname\n1,al\n"] });
    expect(mcp.elicitations.map((request) => request.message)).toEqual([
      expect.stringContaining("users: id"),
      expect.stringContaining("Full values:\n  users: nickname"),
    ]);
  });
});
