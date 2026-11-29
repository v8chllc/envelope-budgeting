import { expect, it } from "vitest";
import { fileTooLarge, MAX_EXPORT_BYTES } from "./upload-limit";
it("accepts files within the action envelope and rejects larger files", () => {
  expect(fileTooLarge(660024)).toBe(false);
  expect(fileTooLarge(MAX_EXPORT_BYTES)).toBe(false);
  expect(fileTooLarge(MAX_EXPORT_BYTES + 1)).toBe(true);
});
