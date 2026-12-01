import { MySqlContainer, type StartedMySqlContainer } from "@testcontainers/mysql";
import type { TestProject } from "vitest/node";
import { type MysqlServer, type MysqlVersion, mysqlVersions } from "#/mysql-server";

type MysqlServers = Record<MysqlVersion, MysqlServer>;

function hasEveryVersion(servers: Readonly<Partial<MysqlServers>>): servers is MysqlServers {
  return mysqlVersions.every((version) => servers[version] !== undefined);
}

function serverOf(container: StartedMySqlContainer): MysqlServer {
  return {
    host: container.getHost(),
    port: container.getPort(),
    rootPassword: container.getRootPassword(),
  };
}

/** Vitest global setup: starts one MySQL container per tested version, stopping them when the run ends. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const started = await Promise.all(
    mysqlVersions.map(
      async (version) => [version, await new MySqlContainer(`mysql:${version}`).start()] as const,
    ),
  );

  const servers: Partial<MysqlServers> = Object.fromEntries(
    started.map(([version, container]) => [version, serverOf(container)]),
  );
  if (!hasEveryVersion(servers)) {
    throw new Error("A MySQL container is missing");
  }
  project.provide("mysqlServers", servers);

  return async () => {
    await Promise.all(started.map(([, container]) => container.stop()));
  };
}
