import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("budgeting migration", () => {
  it("adds one migration without dropping existing objects", () => {
    const baseline = new Set(["0000_free_jackal.sql", "0001_smiling_madripoor.sql", "0002_thin_goblin_queen.sql", "0003_broad_malice.sql"]);
    const added = readdirSync("drizzle").filter((name) => name.endsWith(".sql") && !baseline.has(name));
    expect(added).toHaveLength(1);
    expect(readFileSync(`drizzle/${added[0]}`, "utf8")).not.toMatch(/drop/i);
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string }[] };
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual([...baseline, ...added]);
  });
});
