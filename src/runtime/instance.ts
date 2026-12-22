import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import Database from "better-sqlite3";

export class InstanceInUse extends Error {}

// Keep the lock off the companion database so observers and backups still work.
// SQLite releases the lock on process exit, including an unclean exit.
export function claimInstance(file: string): () => void {
  if (file === ":memory:") return () => undefined;
  mkdirSync(dirname(file), { recursive: true });
  const canonical = lstatSync(file, { throwIfNoEntry: false })
    ? realpathSync(file)
    : join(realpathSync(dirname(file)), basename(file));
  const target = lstatSync(canonical, { throwIfNoEntry: false });
  if (target && (!target.isFile() || target.nlink !== 1)) throw new Error();
  const path = canonical + ".instance.sqlite";
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1))
    throw new Error();

  const guard = new Database(path, { timeout: 0 });
  try {
    guard.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    guard.close();
    if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY")
      throw new InstanceInUse();
    throw error;
  }
  return () => guard.close();
}
