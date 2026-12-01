import { describe, expect, it } from "vitest";
import { agentTarget, agentUserName } from "#/agent-user";

describe("agentUserName", () => {
  it("names the Agent User from the email hash and the Environment", () => {
    expect(agentUserName("dev@example.com", "staging")).toBe("eb2b6c0d_agent_staging");
  });

  it("lowercases and trims the email before hashing", () => {
    expect(agentUserName("  Dev@Example.COM\n", "dev")).toBe("eb2b6c0d_agent_dev");
  });
});

describe("agentTarget", () => {
  it("names the Agent User and its Safe Schema alike", () => {
    expect(agentTarget("dev@example.com", "staging", "app")).toEqual({
      database: "app",
      agentUser: "eb2b6c0d_agent_staging",
      safeSchema: "eb2b6c0d_agent_staging",
    });
  });

  it.each(["eb2b6c0d_agent_dev", "EB2B6C0D_Agent_Dev"])(
    "refuses the database %s, named like its Safe Schema, which Sync could drop",
    (database) => {
      expect(() => agentTarget("dev@example.com", "dev", database)).toThrow(
        expect.objectContaining({ code: "CONFIG_INVALID" }),
      );
    },
  );
});
