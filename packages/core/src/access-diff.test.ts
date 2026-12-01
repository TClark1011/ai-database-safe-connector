import { describe, expect, it } from "vitest";
import {
  narrowColumns,
  restrictedWideningPrompt,
  safeSchemaChanges,
  wideningColumns,
} from "#/access-diff";

describe("narrowColumns", () => {
  it("keeps each column at the lower of its Desired and Applied Access", () => {
    const desired = new Map([
      ["users", ["id", "email"]],
      ["orders", ["id"]],
    ]);
    const applied = new Map([
      ["users", ["id", "password_hash"]],
      ["audit_log", ["id"]],
    ]);

    expect(narrowColumns(desired, applied)).toEqual(new Map([["users", ["id"]]]));
  });
});

describe("wideningColumns", () => {
  it("lists the desired columns missing from Applied Access", () => {
    const desired = new Map([
      ["users", ["id", "email"]],
      ["orders", ["id"]],
    ]);
    const applied = new Map([
      ["users", ["id", "password_hash"]],
      ["audit_log", ["id"]],
    ]);

    expect(wideningColumns(desired, applied)).toEqual(
      new Map([
        ["users", ["email"]],
        ["orders", ["id"]],
      ]),
    );
  });

  it("finds nothing when Applied Access covers every desired column", () => {
    const desired = new Map([["users", ["id"]]]);

    expect(wideningColumns(desired, new Map([["users", ["email", "id"]]]))).toEqual(new Map());
  });
});

describe("safeSchemaChanges", () => {
  it("replaces views that differ from the target and drops views outside it", () => {
    const target = new Map([
      ["users", ["id", "email"]],
      ["orders", ["id"]],
      ["items", ["id"]],
    ]);
    const views = [
      { name: "users", fullColumns: ["id", "email"], exact: true },
      { name: "orders", fullColumns: ["id"], exact: false },
      { name: "audit_log", fullColumns: ["id"], exact: true },
    ];

    expect(safeSchemaChanges(target, views)).toEqual({
      replace: new Map([
        ["orders", ["id"]],
        ["items", ["id"]],
      ]),
      drop: ["audit_log"],
    });
  });

  it.each([
    ["different columns", ["id", "password_hash"]],
    ["the same columns in another order", ["email", "id"]],
  ])("replaces a view with %s", (_case: string, fullColumns: readonly string[]) => {
    const target = new Map([["users", ["id", "email"]]]);
    const views = [{ name: "users", fullColumns, exact: true }];

    expect(safeSchemaChanges(target, views)).toEqual({
      replace: new Map([["users", ["id", "email"]]]),
      drop: [],
    });
  });
});

describe("restrictedWideningPrompt", () => {
  it("lists every widening column under its new Access Level, sorted", () => {
    const prompt = restrictedWideningPrompt(
      { environment: "prod", database: "app", server: { host: "db.example.com", port: 3306 } },
      new Map([
        ["users", ["id", "email"]],
        ["orders", ["total", "created_at", "id"]],
      ]),
    );

    expect(prompt).toBe(
      'Approve a Widening Change for the Environment "prod"?\n\n' +
        'The agent will be able to read these columns of the database "app" on db.example.com:3306:\n\n' +
        "Full values:\n" +
        "  orders: created_at, id, total\n" +
        "  users: email, id",
    );
  });
});
