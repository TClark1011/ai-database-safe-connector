/** The MySQL versions tests run against: one per supported release line (ADR 0015). */
export const mysqlVersions = ["8.0.46", "8.4.13", "9.7.4"] as const;

export type MysqlVersion = (typeof mysqlVersions)[number];

/** The version tests use unless they run on every one in `mysqlVersions`. */
export const defaultMysqlVersion: MysqlVersion = "8.4.13";

export interface MysqlServer {
  readonly host: string;
  readonly port: number;
  readonly rootPassword: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    mysqlServers: Record<MysqlVersion, MysqlServer>;
  }
}
