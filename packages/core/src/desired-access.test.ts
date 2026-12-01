import { describe, expect, it } from "vitest";
import { resolveFullColumns } from "#/desired-access";

const tableColumns = new Map([
  ["users", ["id", "email", "password_hash", "created_at"]],
  ["orders", ["id", "total", "created_at"]],
  ["audit_log", ["id", "created_at"]],
]);

describe("resolveFullColumns", () => {
  it("gives each listed table its full columns, in the database's column order", () => {
    const full = resolveFullColumns(
      { columnAllowlist: { users: { email: "full", id: "full" } }, globalColumnAllowlist: {} },
      tableColumns,
    );

    expect(full).toEqual(new Map([["users", ["id", "email"]]]));
  });

  it("applies global rules to listed tables only, with a table's own rules overriding them", () => {
    const full = resolveFullColumns(
      {
        columnAllowlist: { users: { created_at: "hidden", email: "full" }, orders: {} },
        globalColumnAllowlist: { id: "full", created_at: "full" },
      },
      tableColumns,
    );

    expect(full).toEqual(
      new Map([
        ["users", ["id", "email"]],
        ["orders", ["id", "created_at"]],
      ]),
    );
  });
});

describe("resolveFullColumns hiding", () => {
  it("hides obfuscated columns", () => {
    const full = resolveFullColumns(
      {
        columnAllowlist: { users: { id: "full", email: "obfuscated" } },
        globalColumnAllowlist: { created_at: "obfuscated" },
      },
      tableColumns,
    );

    expect(full).toEqual(new Map([["users", ["id"]]]));
  });

  it("matches table and column names exactly, leaving out tables with no full columns", () => {
    const full = resolveFullColumns(
      {
        columnAllowlist: {
          Users: { id: "full" },
          orders: { ID: "full", Total: "full" },
          missing: { id: "full" },
          audit_log: { id: "hidden" },
        },
        globalColumnAllowlist: {},
      },
      tableColumns,
    );

    expect(full).toEqual(new Map());
  });
});
