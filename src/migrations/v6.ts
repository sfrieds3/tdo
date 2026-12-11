/* Frozen historical schema and conversion: do not use current application helpers here. */
import type { DatabaseSync } from "node:sqlite";

/**
 * v5 -> v6 schema change. Adds `events`, the append-only per-item history behind `tdo log` and the
 * history section of `tdo show`: one row per recorded change (creation, status, priority, title)
 * with an optional note and a timestamp. Rows cascade with their item.
 */
export function migrateToV6(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE events (
  project_id TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('created','status','priority','title')),
  from_value TEXT,
  to_value TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, item_id, seq),
  FOREIGN KEY (project_id, item_id) REFERENCES items(project_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
`);
}
