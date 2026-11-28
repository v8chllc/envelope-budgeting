import { describe, expect, it, vi } from "vitest";
import { budgetTree, compareNames, envelopePath, folderOptions, isFolderWithin } from "./budget-tree";

const folders = [
  { id: "food", name: "Food", parentFolderId: "home" },
  { id: "home", name: "Home", parentFolderId: null },
];
describe("budget tree helpers", () => {
  it("joins ancestor and category names with the path separator", () => {
    expect(envelopePath({ id: "groceries", name: "Groceries", folderId: "food" }, folders)).toBe("Home › Food › Groceries");
    expect(envelopePath({ id: "hosting", name: "Hosting", folderId: null }, folders)).toBe("Hosting");
  });
  it("orders folders before categories and excludes self and descendants from move choices", () => {
    const rows = [...folders, { id: "business", name: "business", parentFolderId: null }];
    expect(budgetTree(rows, [{ id: "top", name: "AAA", folderId: null }]).map((row) => [row.name, row.depth])).toEqual([["business", 0], ["Home", 0], ["Food", 1], ["AAA", 0]]);
    expect(folderOptions(rows, "home")).toEqual([{ id: "business", path: "business" }]);
    expect(isFolderWithin("food", "home", rows)).toBe(true);
    expect(isFolderWithin("home", "food", rows)).toBe(false);
  });
});


it("sorts using the application locale", () => {
  const spy = vi.spyOn(String.prototype, "localeCompare");
  expect([{ name: "Zeta" }, { name: "Ärenden" }].sort(compareNames).map((x) => x.name)).toEqual(["Ärenden", "Zeta"]);
  expect(spy).toHaveBeenCalledWith(expect.any(String), "en-US");
  spy.mockRestore();
});
