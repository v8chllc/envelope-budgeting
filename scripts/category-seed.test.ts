import { describe, expect, it, vi } from "vitest";
import { parseCategories, seedCategories } from "./category-seed";

describe("category CSV parsing", () => {
  it("reads only the first column with RFC 4180 commas, quotes, newlines and CRLF records", () => {
    expect(parseCategories('.\r\n\r\n"Home: Repairs, supplies",ignored\r\n"A ""quoted"" name",x\r\n"Multi\nline",ignored\r\n Trim : Child ')).toEqual([
      { line: 3, names: ["Home", "Repairs, supplies"] },
      { line: 4, names: ['A "quoted" name'] },
      { line: 5, names: ["Multi\nline"] },
      { line: 6, names: ["Trim", "Child"] },
    ]);
  });
  it.each([
    ["Root::Child", "Line 1: empty name segment."],
    ["Root: ", "Line 1: empty name segment."],
    ["x".repeat(101), "Line 1: a name segment is longer than 100 characters."],
    [".\n \n", "No categories found."],
  ])("rejects invalid input: %j", (csv, message) => {
    expect(() => parseCategories(csv)).toThrow(message);
  });
  it("counts Unicode code points like Settings and the database", () => {
    expect(parseCategories("😀".repeat(100))[0].names[0]).toBe("😀".repeat(100));
    expect(() => parseCategories("😀".repeat(101))).toThrow("Line 1: a name segment is longer than 100 characters.");
  });
});

it("starts a read committed transaction before taking the lock", async () => {
  const query = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ rows: [{ present: true }] }).mockResolvedValueOnce(undefined);
  await expect(seedCategories({ query } as never, [], false, "seed-user")).rejects.toThrow("Refusing to seed");
  expect(query.mock.calls[0][0]).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
});
