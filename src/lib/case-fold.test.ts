import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { caseFold } from "./case-fold";

describe("Unicode simple case folding", () => {
  it("agrees with every mapping in the committed database folding function", () => {
    const migration = readFileSync("drizzle/0002_thin_goblin_queen.sql", "utf8");
    const [source, target] = [...migration.matchAll(/\$fold\$([^]*?)\$fold\$/g)].map((match) => Array.from(match[1]));
    expect(source).toHaveLength(1512);
    expect(target).toHaveLength(source.length);
    for (const [index, character] of source.entries()) {
      expect(caseFold(character)).toBe(target[index]);
      expect(caseFold(target[index])).toBe(target[index]);
    }
  });

  it("preserves literal punctuation and distinct characters without a simple fold", () => {
    expect(caseFold("ΟΣΑ [A].* \\ ı İ ß ẞ 𐐀")).toBe("οσα [a].* \\ ı İ ß ß 𐐨");
  });
});
