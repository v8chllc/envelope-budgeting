import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TopBar } from "../top-bar";
import { SettingsFrame } from "./settings-frame";
import { CategoriesView, CategoryAddForm, CategoryEditForm } from "./categories/categories-view";
import { RuleForm, SavedRulesView } from "./saved-rules-view";
import { CardForm, CardsView } from "./cards/cards-view";

vi.mock("@/server/budget-operations", () => ({}));
vi.mock("@/server/category-rules", () => ({}));
vi.mock("../sign-out", () => ({ signOut: async () => {} }));
const folders = [
  { id: "food", name: "Food", parentFolderId: null },
  { id: "archive", name: "Archive", parentFolderId: "food" },
  { id: "business", name: "Business", parentFolderId: null },
];
const envelopes = [
  { id: "hosting", name: "Hosting", folderId: null },
  { id: "groceries", name: "Groceries", folderId: "food" },
  { id: "dining", name: "Dining", folderId: "food" },
];
const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');
const text = (html: string) => decode(html.replace(/<[^>]*>/g, ""));
const selectOptions = (html: string, id: string) => [...html.match(new RegExp(`<select[^>]*id="${id}"[\\s\\S]*?<\\/select>`))![0].matchAll(/<option[^>]*>(.*?)<\/option>/g)].map((match) => text(match[1]));

describe("Settings rendering", () => {
  it("renders top bar destinations and the shared Settings heading and tabs", () => {
    const bar = renderToStaticMarkup(<TopBar />);
    expect(text(bar)).toContain("Envelope Budgeting");
    expect(bar).toMatch(/href="\/"[^>]*>Budget<\/a>/);
    expect(bar).toMatch(/href="\/cards"[^>]*>Cards<\/a>/);
    expect(bar).toMatch(/href="\/settings\/categories"[^>]*>Settings<\/a>/);
    expect(bar).toMatch(/<button[^>]*>Sign out<\/button>/);
    for (const tab of ["categories", "accounts", "cards", "mappings", "notes", "budget", "claude"] as const) {
      const html = renderToStaticMarkup(<SettingsFrame tab={tab}>Content</SettingsFrame>);
      expect(html).toMatch(/<h1[^>]*>Settings<\/h1>/);
      expect(html).toContain('aria-label="Settings"');
      expect(html).toMatch(/href="\/settings\/categories"[^>]*>Categories<\/a>/);
      expect(html).toMatch(/Categories<\/a>.*>Accounts<\/a>.*>Cards<\/a>/);
      expect(html).toMatch(/href="\/settings\/cards"[^>]*>Cards<\/a>/);
      expect(html).toMatch(/href="\/settings\/claude"[^>]*>Claude<\/a>/);
      expect(html).toMatch(new RegExp(`<a(?=[^>]*href="/settings/${tab}")(?=[^>]*aria-current="page")[^>]*>`));
    }
  });

  it.each([false, true])("uses identical frame markup for each available tab; owner=%s", (owner) => {
    const tabs = ["categories", "accounts", "cards", "mappings", "notes", "budget", "claude", "users"] as const;
    const availableTabs = tabs.filter((tab) => tab !== "users" || owner);
    const normalized = availableTabs.map((tab) => {
      const html = renderToStaticMarkup(<SettingsFrame tab={tab} owner={owner}>Content</SettingsFrame>);
      const active = [...html.matchAll(/<a[^>]*aria-current="page"[^>]*>/g)].map((match) => match[0]);
      expect(active).toHaveLength(1);
      expect(active[0]).toContain(`href="/settings/${tab}"`);
      expect(active[0]).toContain("border-indigo-600 text-indigo-700");
      expect(html.includes('href="/settings/users"')).toBe(owner);
      return html.replace(active[0], active[0]
        .replace(' aria-current="page"', "")
        .replace("border-indigo-600 text-indigo-700", "border-transparent text-slate-500 hover:text-slate-800"));
    });
    expect(normalized[0]).toContain('<main class="mx-auto max-w-6xl px-6 py-10">');
    for (const html of normalized) expect(html).toBe(normalized[0]);
  });

  it("renders the full category tree in order without arrows, with depth indentation and folder options", () => {
    const html = renderToStaticMarkup(<CategoriesView folders={folders} envelopes={envelopes} />);
    const rows = [...html.matchAll(/<tr[^>]*data-depth="(\d+)"[^>]*>(.*?)<\/tr>/g)];
    expect(rows.map((match) => text(match[2]).replace(/Edit$/, ""))).toEqual(["Business", "Food", "Archive", "Dining", "Groceries", "Hosting"]);
    expect(rows.map((match) => Number(match[1]))).toEqual([0, 0, 1, 1, 1, 0]);
    expect(rows.map((match) => match[2].match(/padding-inline-start:(\d+)(?:px)?/)?.[1])).toEqual(["0", "0", "24", "24", "24", "0"]);
    expect(rows.every((match) => (match[2].match(/<button/g) ?? []).length === 1)).toBe(true);
    expect(selectOptions(html, "add-folder")).toEqual(["Top level", "Business", "Food", "Food › Archive"]);
  });

  it("pre-fills edit values and excludes the folder and its descendants from the folder selector", () => {
    const html = renderToStaticMarkup(<CategoriesView folders={folders} envelopes={envelopes} editing={{ kind: "folder", id: "food" }} />);
    expect(selectOptions(html, "edit-folder")).toEqual(["Top level", "Business"]);
    expect(html).toMatch(/id="edit-name"[^>]*value="Food"/);
    expect(html).toMatch(/<option value="" selected="">Top level<\/option>/);
    const category = renderToStaticMarkup(<CategoriesView folders={folders} envelopes={envelopes} editing={{ kind: "envelope", id: "groceries" }} />);
    expect(selectOptions(category, "edit-folder")).toEqual(["Top level", "Business", "Food", "Food › Archive"]);
    expect(category).toMatch(/<option value="food" selected="">Food<\/option>/);
  });

  it("keeps a missing edited category and its error visible", () => {
    const editingSnapshot = { kind: "envelope" as const, id: "gone", name: "Draft", depth: 0, parentId: null };
    const html = renderToStaticMarkup(<CategoriesView folders={[]} envelopes={[]} editing={editingSnapshot} editingSnapshot={editingSnapshot} editError="Refresh the page and try again." />);
    expect(html).toMatch(/id="edit-name"[^>]*value="Draft"/);
    expect(html).toMatch(/<form[\s\S]*<p role="alert"[^>]*>Refresh the page and try again\.<\/p><\/form>/);
  });

  it.each(["folder", "envelope"] as const)("does not render an inactive missing %s snapshot", (kind) => {
    const editingSnapshot = { kind, id: "gone", name: "Deleted", depth: 0, parentId: null };
    for (const editing of [null, { kind, id: "other" }]) {
      const html = renderToStaticMarkup(<CategoriesView folders={[]} envelopes={[]} editing={editing} editingSnapshot={editingSnapshot} />);
      expect(text(html)).toContain("No categories yet.");
      expect(text(html)).not.toContain("Deleted");
    }
  });

  it("renders exact Categories copy, add controls and the empty state", () => {
    const html = renderToStaticMarkup(<CategoriesView folders={[]} envelopes={[]} />);
    const copy = text(html);
    for (const value of [
      "Categories are your envelopes. Folders only group them; nest them as deep as you like. Only categories take transactions.",
      "In folder", "Top level", "Name", "Add category", "Add folder",
      "No categories yet. Add a folder or a category above.",
      "Add a category or a folder with the same name and folder fields; choose Top level for the root. Edit renames, moves or deletes. A folder must be empty to delete, and a category used in a card's latest run, a mapping or a note can't be deleted.",
    ]) expect(copy).toContain(value);
    const populated = renderToStaticMarkup(<CategoriesView folders={folders} envelopes={envelopes} />);
    expect(populated).toMatch(/<th[^>]*>Category<\/th>/);
    for (const kind of ['envelope', 'folder']) expect(html.match(new RegExp(`<button[^>]*value="${kind}"[^>]*>`))![0]).toContain('name="kind"');
  });

  it.each(["folder", "envelope"] as const)("renders the exact %s edit controls and form-local error", (kind) => {
    const html = renderToStaticMarkup(<CategoryEditForm item={{ id: "food", name: "Food", kind, depth: 0, parentId: null }} folders={folders} error="Enter a name." />);
    for (const value of ["Name", "In folder", "Save", "Delete", "Cancel"]) expect(text(html)).toContain(value);
    expect(html).toMatch(/<form[\s\S]*<p role="alert"[^>]*>Enter a name\.<\/p><\/form>/);
  });

  it("renders the category-add error inside its form", () => {
    const html = renderToStaticMarkup(<CategoryAddForm folders={[]} error="Enter a name." />);
    expect(html).toMatch(/<form[\s\S]*<p role="alert"[^>]*>Enter a name\.<\/p><\/form>/);
  });

  it("renders exact Cards copy, issuer labels, alphabetical rows and the empty state", () => {
    const html = renderToStaticMarkup(<CardsView cards={[{ id: "z", name: "Zeta", format: "amex" }, { id: "a", name: "alpha", format: "chase" }]} />);
    for (const copy of ["Each card uses its issuer’s export format, Amex or Chase. The app reads that format’s columns and sign rule.", "Add card", "Card", "Issuer format", "American Express", "Chase", "Edit"]) expect(text(html)).toContain(copy);
    expect([...html.matchAll(/<tbody>[\s\S]*?<\/tbody>/g)][0][0].indexOf("alpha")).toBeLessThan(html.match(/<tbody>[\s\S]*?<\/tbody>/)![0].indexOf("Zeta"));
    expect(text(renderToStaticMarkup(<CardsView cards={[]} />))).toContain("No cards yet. Add a card for each issuer export you reconcile.");
  });

  it.each([false, true])("renders the card form and its local error; editing=%s", (editing) => {
    const card = editing ? { id: "one", name: "Example", format: "chase" as const } : undefined;
    const html = renderToStaticMarkup(<CardForm card={card} error="Enter a name." />);
    for (const copy of ["Name", "Issuer format", "American Express", "Chase", "Save", "Cancel"]) expect(text(html)).toContain(copy);
    expect(text(html).includes("Delete")).toBe(editing);
    expect(html).toMatch(/<form[\s\S]*<p role="alert"[^>]*>Enter a name\.<\/p><\/form>/);
    if (editing) { expect(html).toContain('value="Example"'); expect(html).toMatch(/<option value="chase" selected="">Chase<\/option>/); }
  });
});

describe("saved rule screens", () => {
  const categories = [{ id: "groceries", path: "Food › Groceries" }];
  const mapping = { id: "map", text: "Example shop", envelopeId: "groceries" };
  const note = { id: "note", text: "Example shop", envelopeId: "groceries", amountCents: -1250, date: "2026-11-13" };

  it("renders both empty states and only allows notes to be added", () => {
    const mappings = text(renderToStaticMarkup(<SavedRulesView kind="mappings" rows={[]} categories={categories} />));
    expect(mappings).toContain("No mappings yet");
    expect(mappings).toContain("Tick “Remember for this payee” when you choose a category on Categorize.");
    expect(mappings).not.toContain("Add mapping");
    const notes = text(renderToStaticMarkup(<SavedRulesView kind="notes" rows={[]} categories={categories} />));
    expect(notes).toContain("No notes yet");
    expect(notes).toContain("Add note");
    expect(notes).toContain("Add a note when a purchase needs a different category than its payee usually gets.");
  });

  it("renders mapping list, editing form and local save error", () => {
    const html = renderToStaticMarkup(<SavedRulesView kind="mappings" rows={[mapping]} categories={categories} editor={{ row: mapping }} error="Another mapping already uses this match text. Nothing was saved." />);
    for (const value of ["Match text", "Example shop", "Food › Groceries", "Edit", "Save", "Delete", "Cancel"]) expect(text(html)).toContain(value);
    expect(html).toMatch(/<form[\s\S]*<p role="alert"[^>]*>Another mapping already uses this match text\. Nothing was saved\.<\/p><\/form>/);
  });

  it("renders notes list, add form and edit form with its save error", () => {
    const html = renderToStaticMarkup(<SavedRulesView kind="notes" rows={[note]} categories={categories} editor={{}} />);
    for (const value of ["Payee text", "Amount", "Date", "Category", "Example shop", "Food › Groceries", "−$12.50", "Nov 13, 2026", "Save", "Cancel"]) expect(text(html)).toContain(value);
    expect(text(html)).not.toContain("Delete");
    const edit = renderToStaticMarkup(<RuleForm kind="notes" categories={categories} row={note} error="Enter a valid calendar date." />);
    expect(edit).toMatch(/name="amount"[^>]*value="-12.50"/);
    expect(edit).toMatch(/name="date"[^>]*value="2026-11-13"/);
    expect(text(edit)).toContain("Delete");
    expect(edit).toMatch(/<form[\s\S]*<p role="alert"[^>]*>Enter a valid calendar date\.<\/p><\/form>/);
  });
});
