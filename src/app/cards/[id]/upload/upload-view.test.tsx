import { readFileSync } from "node:fs";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { amex } from "@/lib/transformers/amex";
import type { LoadError } from "@/server/run-operations";
import { UploadView } from "./upload-view";

vi.mock("./actions", () => ({ submitUpload: vi.fn() }));
const card = { id: "amex", name: "Example Amex", format: "amex" as const };
const cards = [card, { id: "chase", name: "Example Chase", format: "chase" as const }];
const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
const converted = amex(readFileSync("tests/fixtures/amex-platinum.csv", "utf8"));
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  const all: ReactElement<Record<string, unknown>>[] = [];
  Children.forEach(node, (child) => {
    if (isValidElement<Record<string, unknown>>(child)) {
      all.push(child);
      all.push(...elements(child.props.children as ReactNode));
    }
  });
  return all;
}

describe("Upload rendering and input controls", () => {
  it("renders exact initial copy, card choices, fields, cancel and disabled Load rows", () => {
    const html = renderToStaticMarkup(<UploadView card={card} cards={cards} />);
    for (const copy of [
      "1. Upload → 2. Reconcile → 3. Categorize → 4. Split", "Example Amex: upload export",
      "Pick the card, enter its current balance from the issuer's site, then drop its CSV here",
      "Card", "Current card balance", "Drop the card’s CSV export here", "or click to choose a file · Amex or Chase format",
      "Replaces this card's latest run", "Cancel",
    ]) expect(text(html)).toContain(copy);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Load rows<\/button>/);
    expect(html).toMatch(/href="\/cards"[^>]*>Cancel<\/a>/);
    expect(html).toContain('type="file"');
    expect(html.match(/<input id="upload-balance"[^>]*>/)![0]).not.toContain("maxLength");
    expect(html).toContain('accept=".csv,text/csv"');
    expect(html).toMatch(/<option value="chase">Example Chase<\/option>/);
    expect(html).not.toContain('role="alert"');
  });

  it("shows filename, full count and only the first five converted rows with signed Debit/Credit", () => {
    const html = renderToStaticMarkup(<UploadView card={card} cards={cards} filename="synthetic.csv" preview={converted} />);
    for (const copy of ["synthetic.csv", "6 rows · columns match the Amex format · Drop another file to replace", "Preview: first 5 converted rows", "Date", "Description", "Debit", "Credit", "Load 6 rows"]) expect(text(html)).toContain(copy);
    const rows = [...html.matchAll(/<tbody>(.*?)<\/tbody>/g)][0][1];
    expect([...rows.matchAll(/<tr/g)]).toHaveLength(5);
    expect(rows).toContain("Nov 14");
    expect(rows).toMatch(/Synthetic market<\/td><td[^>]*>\$42\.15<\/td><td[^>]*><\/td>/);
    expect(rows).toMatch(/Synthetic credit<\/td><td[^>]*><\/td><td[^>]*>−\$25\.45<\/td>/);
    expect(rows).not.toContain("Synthetic stationery");
    expect(html).toMatch(/<button(?![^>]* disabled=)[^>]*>Load 6 rows<\/button>/);
  });

  it.each(cards)("renders the exact invalid-file zones and alerts for $name", (selected) => {
    const format = selected.format === "amex" ? "Amex" : "Chase";
    const cases: [LoadError, string, string][] = [
      [{ kind: "columns_mismatch" }, `Columns don’t match the ${format} format · Drop another file to replace`, `This file’s columns don’t match the ${format} format, so nothing was loaded. Check that you picked the right card, then drop its export again.`],
      [{ kind: "no_rows" }, "No transaction rows · Drop another file to replace", "This file has no transaction rows, so nothing was loaded. Download the export again from the issuer’s site."],
      [{ kind: "bad_row", row: 2, reason: "description" }, "Row 2 can't be read · Drop another file to replace", "Row 2 has a description that can't be read, so nothing was loaded."],
      [{ kind: "bad_row", row: 2 }, "Row 2 can't be read · Drop another file to replace", `Row 2 has a date or amount the ${format} format can't read, so nothing was loaded.`],
    ];
    for (const [error, zone, message] of cases) {
      const html = renderToStaticMarkup(<UploadView card={selected} cards={cards} filename="synthetic.csv" preview={error as Exclude<LoadError, { kind: "balance_error" } | { kind: "missing_card" }>} />);
      expect(text(html)).toContain(zone);
      expect(text(html.match(/<p role="alert"[^>]*>(.*?)<\/p>/)![0])).toBe(message);
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Load rows<\/button>/);
    }
  });

  it("places the balance error under its field and retains the usable preview", () => {
    const html = renderToStaticMarkup(<UploadView card={card} cards={cards} preview={converted} error={{ kind: "balance_error" }} />);
    expect(html).toMatch(/id="upload-balance"[^>]*aria-invalid="true"[^>]*aria-describedby="balance-error"/);
    expect(html).toMatch(/<\/label><p id="balance-error" role="alert"[^>]*>Enter the card balance, such as 1,820\.35\.<\/p>/);
    expect(text(html)).toContain("Preview: first 5 converted rows");
  });

  it("passes the selected and dropped File objects and selected card to their live handlers", () => {
    const onFile = vi.fn(), onCard = vi.fn();
    const tree = elements(UploadView({ card, cards, onFile, onCard }));
    const input = tree.find((item) => item.type === "input" && item.props.id === "upload-file")!;
    const zone = tree.find((item) => item.type === "label" && item.props.htmlFor === "upload-file")!;
    const select = tree.find((item) => item.type === "select")!;
    const selected = new File(["Date,Description,Amount"], "selected.csv");
    const dropped = new File(["Transaction Date,Description,Amount"], "dropped.csv");
    (input.props.onChange as (event: unknown) => void)({ currentTarget: { files: [selected] } });
    const preventDefault = vi.fn();
    (zone.props.onDrop as (event: unknown) => void)({ preventDefault, dataTransfer: { files: [dropped] } });
    (select.props.onChange as (event: unknown) => void)({ currentTarget: { value: "chase" } });
    expect(onFile.mock.calls).toEqual([[selected], [dropped]]);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onCard).toHaveBeenCalledWith("chase");
  });
});
