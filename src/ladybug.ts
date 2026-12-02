import { createRequire } from "node:module";

// Only the upstream wrapper surface Mnemos uses. Keeping these internal types
// independent of optional installs lets the same source type-check on every OS.
export type LbugValue = null | boolean | number | bigint | string | Date
  | LbugValue[] | Map<LbugValue, LbugValue> | { [key: string]: LbugValue };

export interface QueryResult {
  getAll(): Promise<Record<string, LbugValue>[]>;
  close(): void;
}
interface PreparedStatement {
  isSuccess(): boolean;
  getErrorMessage(): string;
}
export interface Database {
  init(): Promise<void>;
  close(): Promise<void>;
}
export interface Connection {
  init(): Promise<void>;
  close(): Promise<void>;
  setQueryTimeout(timeout: number): void;
  prepare(query: string): Promise<PreparedStatement>;
  execute(statement: PreparedStatement, params?: Record<string, LbugValue>): Promise<QueryResult | QueryResult[]>;
  query(query: string): Promise<QueryResult | QueryResult[]>;
}
interface Binding {
  Database: new(path?: string, bufferManagerSize?: number) => Database;
  Connection: new(database: Database, threads?: number) => Connection;
}

const platforms = new Set(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]);
const require = createRequire(import.meta.url);
let loaded: Binding | undefined;

export function ladybugPackageFor(platform: string, arch: string): string {
  const target = `${platform}-${arch}`;
  if (!platforms.has(target)) {
    throw new Error(`LadybugDB has no prebuilt Mnemos package for ${target}. Supported targets: ${[...platforms].join(", ")}.`);
  }
  return `@ladybugdb/core-${target}`;
}

/** Select the official wrapper and binary together; never download or build at runtime. */
export function loadLadybug(): Binding {
  if (loaded) return loaded;
  const name = ladybugPackageFor(process.platform, process.arch);
  let entry: string;
  try { entry = require.resolve(name); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
    throw new Error(`LadybugDB binary package ${name} is missing. Reinstall Mnemos with optional dependencies enabled (--include=optional).`, { cause: error });
  }
  try {
    loaded = require(entry) as Binding;
    return loaded;
  } catch (error) {
    throw new Error(`Cannot load LadybugDB binary package ${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
