import { describe, expect, it } from "vitest";
import {
  onlyUsersId,
  queryAsAgent,
  restricted,
  runSync,
  setUpSync,
  unrestricted,
  usersIdRows,
} from "#/sync.test-support";

describe("sync on a restricted Environment", () => {
  it("asks before widening, then applies the approved columns", async () => {
    const fixture = await setUpSync();

    const asked = await runSync(fixture, onlyUsersId, "unanswered");
    expect(asked.outcome.kind).toBe("needs-approval");
    await expect(queryAsAgent(fixture, "SELECT id FROM users")).rejects.toThrow(/doesn't exist/u);

    const approved = await runSync(fixture, onlyUsersId, "approved");
    expect(approved.outcome).toEqual({ kind: "synced", notes: [] });
    await expect(queryAsAgent(fixture, "SELECT * FROM users")).resolves.toEqual(usersIdRows);
  });

  it("applies a Narrowing Change even when the widening alongside it is declined", async () => {
    const fixture = await setUpSync();
    await runSync(
      fixture,
      restricted({ users: { id: "full", password_hash: "full" } }),
      "approved",
    );

    const { outcome } = await runSync(
      fixture,
      restricted({ users: { id: "full" }, orders: { id: "full" } }),
      "declined",
    );

    expect(outcome).toMatchObject({ kind: "synced", notes: [expect.stringMatching(/declined/u)] });
    await expect(queryAsAgent(fixture, "SELECT * FROM users")).resolves.toEqual(usersIdRows);
    await expect(queryAsAgent(fixture, "SELECT id FROM orders")).rejects.toThrow(/doesn't exist/u);
  });

  it("asks nothing once the applied state matches", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, onlyUsersId, "approved");

    const { prompts } = await runSync(fixture, onlyUsersId, "approved");

    expect(prompts).toEqual([]);
  });
});

describe("sync of drifted views", () => {
  it("rebuilds a drifted view without asking", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, onlyUsersId, "approved");
    const { safeSchema, database } = fixture.target;
    await fixture.test.admin.query(
      `ALTER SQL SECURITY INVOKER VIEW \`${safeSchema}\`.users AS SELECT id FROM \`${database}\`.users`,
    );
    await expect(queryAsAgent(fixture, "SELECT id FROM users")).rejects.toMatchObject({
      code: "QUERY_FAILED",
    });

    const { prompts } = await runSync(fixture, onlyUsersId, "declined");

    expect(prompts).toEqual([]);
    await expect(queryAsAgent(fixture, "SELECT * FROM users")).resolves.toEqual(usersIdRows);
  });
});

describe("sync switching modes", () => {
  it("switches from unrestricted to restricted without asking", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, unrestricted, "approved");

    const { outcome, prompts } = await runSync(fixture, onlyUsersId, "declined");

    expect(outcome).toEqual({ kind: "synced", notes: [] });
    expect(prompts).toEqual([]);
    await expect(
      queryAsAgent(fixture, "SELECT password_hash FROM users", fixture.target.database),
    ).rejects.toMatchObject({ code: "QUERY_FAILED" });
    await expect(queryAsAgent(fixture, "SELECT * FROM users")).resolves.toEqual(usersIdRows);
  });

  it("stays restricted when switching to unrestricted is declined", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, onlyUsersId, "approved");

    const { prompts } = await runSync(fixture, unrestricted, "declined");

    expect(prompts).toEqual([expect.stringMatching(/every column of every table/u)]);
    await expect(
      queryAsAgent(fixture, "SELECT id FROM orders", fixture.target.database),
    ).rejects.toMatchObject({ code: "QUERY_FAILED" });
    await expect(queryAsAgent(fixture, "SELECT id FROM users")).resolves.toEqual(usersIdRows);
  });

  it("switches to unrestricted once approved, dropping the Safe Schema", async () => {
    const fixture = await setUpSync();
    await runSync(fixture, onlyUsersId, "approved");

    await runSync(fixture, unrestricted, "approved");

    await expect(
      queryAsAgent(fixture, "SELECT password_hash FROM users", fixture.target.database),
    ).resolves.toEqual({ columns: ["password_hash"], rows: [["abc"]] });
    await expect(queryAsAgent(fixture, "SELECT id FROM users")).rejects.toMatchObject({
      code: "QUERY_FAILED",
    });
  });
});
