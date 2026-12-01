import type { DatabaseAdapter } from "@ai-database-safety-experiment/core";
import { readAppliedAccess } from "#/applied-access";
import { closeQuietly, openConnection } from "#/connection";
import { runReadOnlyQuery } from "#/query";
import { applySafeSchema, dropSafeSchema, readTableColumns } from "#/safe-schema";
import {
  createAgentUser,
  grantUnrestricted,
  revokeUnrestricted,
  setAgentUserPassword,
} from "#/unrestricted";

/** The MySQL Database Adapter. */
export const mysqlAdapter: DatabaseAdapter = {
  openAdminSession: async (settings) => {
    const connection = await openConnection(settings);
    return {
      readAppliedAccess: (target) => readAppliedAccess(connection, target),
      readTableColumns: (database) => readTableColumns(connection, database),
      createAgentUser: (agentUser, password) => createAgentUser(connection, agentUser, password),
      setAgentUserPassword: (agentUser, password) =>
        setAgentUserPassword(connection, agentUser, password),
      grantUnrestricted: (target) => grantUnrestricted(connection, target),
      revokeUnrestricted: (target) => revokeUnrestricted(connection, target),
      applySafeSchema: (target, changes) => applySafeSchema(connection, target, changes),
      dropSafeSchema: (target) => dropSafeSchema(connection, target),
      close: () => closeQuietly(connection),
    };
  },
  runReadOnlyQuery,
};
