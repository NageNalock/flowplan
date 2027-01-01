// Consistent SQLite snapshot via VACUUM INTO.
import { run } from "./db";

export async function snapshotDatabase(path: string) {
  await run(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
}
