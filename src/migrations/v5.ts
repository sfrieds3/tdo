/* Frozen historical schema and conversion: do not use current application helpers here. */
import type { DatabaseSync } from "node:sqlite";

/**
 * v4 -> v5 schema change. `trash` keeps a whole item (its row, tags, notes, and links) as JSON after
 * `tdo rm`, so a delete is recoverable with `tdo restore`. `deleted_at` orders the listing, and the
 * (project_id, item_id) primary key keeps one entry per item number.
 */
export function migrateToV5(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE trash (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL,
  deleted_at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (project_id, item_id)
) WITHOUT ROWID;
CREATE INDEX trash_deleted ON trash(deleted_at);
`);
}
