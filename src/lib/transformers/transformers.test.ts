import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { amex } from "./amex";
import { chase } from "./chase";
import { normalizeBalance, parseCents } from "./shared";

const fixture = (name: string) => readFileSync(`tests/fixtures/${name}.csv`, "utf8");

describe("issuer transformers", () => {
  it("converts every Amex Business row with charges positive and payments negative", () => {
    expect(amex(fixture("amex-business"))).toEqual({ kind: "rows", rows: [
      { date: "2026-11-14", description: "Example Cafe, North", amountCents: 6420, position: 1 },
      { date: "2026-11-15", description: "Synthetic payment", amountCents: -120000, position: 2 },
      { date: "2026-11-16", description: "Synthetic books", amountCents: 99990, position: 3 },
    ] });
  });

  it("converts every BOM-prefixed Amex Platinum row and discards member and account columns", () => {
    expect(amex(fixture("amex-platinum"))).toEqual({ kind: "rows", rows: [
      { date: "2026-11-14", description: "Synthetic market", amountCents: 4215, position: 1 },
      { date: "2026-11-15", description: "Synthetic credit", amountCents: -2545, position: 2 },
      { date: "2026-11-16", description: "Synthetic hardware", amountCents: 1500, position: 3 },
      { date: "2026-11-17", description: "Synthetic transit", amountCents: 875, position: 4 },
      { date: "2026-11-18", description: "Synthetic lunch", amountCents: 1200, position: 5 },
      { date: "2026-11-19", description: "Synthetic stationery", amountCents: 650, position: 6 },
    ] });
  });

  it("converts every Chase row by reversing its issuer sign", () => {
    expect(chase(fixture("chase"))).toEqual({ kind: "rows", rows: [
      { date: "2026-11-14", description: "Synthetic groceries", amountCents: 7410, position: 1 },
      { date: "2026-11-15", description: "Synthetic payment", amountCents: -50000, position: 2 },
    ] });
  });

  it("rejects wrong-issuer and missing-Amount headers", () => {
    expect(amex(fixture("chase"))).toEqual({ kind: "columns_mismatch" });
    expect(chase(fixture("amex-business"))).toEqual({ kind: "columns_mismatch" });
    expect(amex("Date,Description\n11/14/2026,Example")).toEqual({ kind: "columns_mismatch" });
    expect(chase("Transaction Date,Description\n11/14/2026,Example")).toEqual({ kind: "columns_mismatch" });
  });

  describe.each([["Amex", amex, "Date"], ["Chase", chase, "Transaction Date"]] as const)("%s file rejection", (_name, convert, dateHeader) => {
    it("returns no_rows for a header-only file and all-blank data records", () => {
      expect(convert(`${dateHeader},Description,Amount\n`)).toEqual({ kind: "no_rows" });
      expect(convert(`${dateHeader},Description,Amount\r\n\r\n , , \r\n`)).toEqual({ kind: "no_rows" });
    });
    it("identifies the data-row number of an impossible calendar date", () => {
      expect(convert(`${dateHeader},Description,Amount\n11/14/2026,Example,1.00\n02/30/2026,Example,2.00`)).toEqual({ kind: "bad_row", row: 2 });
    });
    it("rejects NUL descriptions with the data-row number", () => {
      expect(convert(`${dateHeader},Description,Amount\n11/14/2026,Example,1.00\n11/15/2026,bad\0description,2.00`)).toEqual({ kind: "bad_row", row: 2, reason: "description" });
    });
    it("identifies the data-row number of an unreadable amount", () => {
      expect(convert(`${dateHeader},Description,Amount\n11/14/2026,Example,1.00\n11/15/2026,Example,12.345`)).toEqual({ kind: "bad_row", row: 2 });
    });
  });

  it("handles trimmed headers, CRLF, quoted commas, escaped quotes and quoted newlines", () => {
    expect(amex(' Date , Description , Amount ,Extra\r\n02/29/2024,"Synthetic ""shop"",\r\nNorth   ","1,234.56",ignored')).toEqual({ kind: "rows", rows: [
      { date: "2024-02-29", description: 'Synthetic "shop",\r\nNorth', amountCents: 123456, position: 1 },
    ] });
  });

  it("does not turn malformed quoted data into accepted transactions", () => {
    expect(amex('Date,Description,Amount\n11/14/2026,"Unclosed,12.00')).toEqual({ kind: "bad_row", row: 1 });
  });
});

describe("whole-cent decimal parsing", () => {
  it.each([["1,820.35", 182035], ["1820.35", 182035], ["-12.50", -1250], ["999.9", 99990], ["0.01", 1]])("parses %s exactly", (input, expected) => {
    expect(parseCents(input)).toBe(expected);
  });
  it.each(["", "12.345", "1,23.45", "1e3", "Infinity", "9007199254740992"])("rejects an unreadable or inexact decimal %s", (input) => {
    expect(parseCents(input)).toBeNull();
  });
});

it("validates the entire balance before normalizing it", () => {
  expect(normalizeBalance(" ".repeat(30) + "1820.35")).toBe("1820.35");
  expect(normalizeBalance("0".repeat(40) + "12.50")).toBe("12.50");
  expect(normalizeBalance(" ".repeat(30) + "1820.35x")).toBeNull();
});
