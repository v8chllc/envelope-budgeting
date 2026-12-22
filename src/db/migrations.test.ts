import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("budgeting migration", () => {
  it("adds one ownership migration replacing only name indexes", () => {
    const baseline = new Set(["0000_free_jackal.sql", "0001_smiling_madripoor.sql", "0002_thin_goblin_queen.sql", "0003_broad_malice.sql", "0004_lyrical_colleen_wing.sql"]);
    const added = readdirSync("drizzle").filter((name) => name.endsWith(".sql") && !baseline.has(name));
    expect(added).toHaveLength(1);
    const migration = readFileSync(`drizzle/${added[0]}`, "utf8");
    expect(migration.match(/DROP INDEX "[^"]+"/g)).toEqual([
      'DROP INDEX "card_name_unique"', 'DROP INDEX "envelope_root_name_unique"',
      'DROP INDEX "envelope_folder_name_unique"', 'DROP INDEX "folder_root_name_unique"',
      'DROP INDEX "folder_sibling_name_unique"',
    ]);
    expect(migration.replace(/DROP INDEX "[^"]+"/g, "")).not.toMatch(/drop/i);
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string }[] };
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual([...baseline, ...added]);
  });
});
