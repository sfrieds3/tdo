/* Frozen historical schema and conversion: do not use current application helpers here. */
import type { DatabaseSync } from "node:sqlite";

/**
 * v6 -> v7 schema change. `items.due_date` is a nullable calendar date (`YYYY-MM-DD`) for when an
 * item should be done; NULL means no due date. It is plain text so sorting and range comparisons
 * work lexicographically, and validation lives in the CLI/core layer.
 */
export function migrateToV7(db: DatabaseSync): void {
  db.exec("ALTER TABLE items ADD COLUMN due_date TEXT;");
}
