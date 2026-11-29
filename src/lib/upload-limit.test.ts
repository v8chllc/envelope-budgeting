import { expect, it } from "vitest";
import { fileTooLarge } from "./upload-limit";
it("keeps exports within the action transport budget", () => {
  expect(fileTooLarge(512 * 1024)).toBe(false);
  expect(fileTooLarge(512 * 1024 + 1)).toBe(true);
});
