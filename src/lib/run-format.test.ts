import { expect, it } from "vitest";
import { money } from "./run-format";
it("formats safe integer cents without rounding", () => {
  expect(money(9007199254740991)).toBe("$90,071,992,547,409.91");
  expect(money(-9007199254740991)).toBe("−$90,071,992,547,409.91");
});
