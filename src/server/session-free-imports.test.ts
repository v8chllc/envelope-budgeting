import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("imports the session-free operations in the Node script runtime", () => {
  const script = `
    await import("./src/server/budget-operations-db.ts");
    await import("./src/server/run-operations-db.ts");
    await import("./src/server/category-rules-db.ts");
  `;
  expect(() => execFileSync(process.execPath, [
    "--conditions=react-server", "--import", "tsx", "--input-type=module", "-e", script,
  ])).not.toThrow();
});
