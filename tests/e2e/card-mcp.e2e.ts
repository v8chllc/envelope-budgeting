import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";
import { browserOrigin } from "../support/browser-env";

// The Settings page briefly displays a synthetic one-time credential.
test.use({ screenshot: "off", trace: "off", video: "off" });

type CardUpload = {
  upload: { id: string; step: string; paymentRecorded: boolean };
  rows: { id: string; description: string; open: boolean }[];
  categoryTotals: { envelopeId: string; amountCents: number }[];
};
type Payment = { payee: string; amountCents: number; source: string; lines: { envelopeId: string; amountCents: number }[] };

async function tool<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !Array.isArray(result.content) || result.content[0]?.type !== "text") {
    throw new Error(`MCP tool ${name} failed.`);
  }
  return JSON.parse(result.content[0].text) as T;
}

test("works a card upload through MCP and records the matching payment in Split", async ({ page }) => {
  const cardName = "Example MCP journey";
  await page.goto("/settings/cards");
  await page.getByRole("button", { name: "Add card" }).click();
  const addCard = page.getByRole("form", { name: "Add card" });
  await addCard.getByLabel("Name").fill(cardName);
  await addCard.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("cell", { name: cardName, exact: true })).toBeVisible();

  // Obtain a fresh credential privately through the same owner session.
  await page.goto("/settings/claude");
  await page.getByRole("button", { name: "Replace key", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Replace key", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Copy your new key now" })).toBeVisible();
  const key = await page.evaluate(() => document.querySelector("code")?.textContent ?? "");
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Expected a new synthetic MCP key.");
  await page.getByRole("button", { name: "Done", exact: true }).click();

  const client = new Client({ name: "card-journey", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/api/mcp", browserOrigin), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }));
  } catch {
    throw new Error("Unable to connect the synthetic MCP client.");
  }
  try {
    const cards = await tool<{ id: string; name: string; upload: CardUpload["upload"] | null }[]>(client, "get_cards");
    const selected = cards.find(card => card.name === cardName);
    if (!selected) throw new Error("Missing synthetic journey card.");
    expect(selected.upload).toBeNull();
    const cardId = selected.id;
    const { envelopes } = await tool<{ envelopes: { id: string; name: string }[] }>(client, "get_categories");
    const groceries = envelopes.find(item => item.name === "Groceries")!.id;
    const dining = envelopes.find(item => item.name === "Dining")!.id;

    const ledgerBefore = await tool<Payment[]>(client, "get_transactions");
    const loaded = await tool<{ uploadId: string; rowCount: number }>(client, "upload_card_export", {
      cardId, csv: "Date,Description,Amount\n12/01/2026,Example MCP groceries,10.00\n12/02/2026,Example MCP refund,-2.00",
      balanceCents: 800, expectedRowCount: 2, expectedChargesCents: 1000, expectedCreditsCents: -200, replacesUploadId: null,
    });
    expect(loaded.rowCount).toBe(2);
    const upload = await tool<CardUpload>(client, "get_card_upload", { cardId });
    expect(upload.upload.id).toBe(loaded.uploadId);
    expect(upload.rows.every(row => !row.open)).toBe(true);
    expect(await tool(client, "set_card_rows_open", { cardId, rowIds: upload.rows.map(row => row.id), open: true })).toEqual({ ok: true });
    for (const [description, envelopeId] of [["Example MCP groceries", groceries], ["Example MCP refund", dining]]) {
      const row = upload.rows.find(row => row.description === description)!;
      expect(await tool(client, "set_card_rows_category", { cardId, rowIds: [row.id], envelopeId })).toEqual({ ok: true });
    }
    const ready = await tool<CardUpload>(client, "get_card_upload", { cardId });
    expect(ready.upload).toMatchObject({ step: "Split ready", paymentRecorded: false });
    expect(ready.categoryTotals).toEqual([{ envelopeId: dining, amountCents: -200 }, { envelopeId: groceries, amountCents: 1000 }]);
    expect(await tool(client, "get_transactions")).toEqual(ledgerBefore);

    await page.goto("/cards");
    const card = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: cardName, exact: true }) });
    await expect(card.getByRole("cell", { name: "Split ready", exact: true })).toBeVisible();
    await card.getByRole("link", { name: "View split" }).click();
    await expect(page.getByRole("row").filter({ hasText: "Food › Groceries" })).toContainText("$10.00");
    await expect(page.getByRole("row").filter({ hasText: "Food › Dining" })).toContainText("−$2.00");
    await page.getByRole("button", { name: "Record payment", exact: true }).click();
    const form = page.getByRole("region", { name: "Record payment", exact: true });
    await form.getByRole("combobox", { name: /^Paying account/ }).selectOption({ label: "Everyday Checking" });
    await form.getByRole("button", { name: "Record $8.00" }).click();
    const recorded = page.getByRole("region", { name: "Payment recorded", exact: true });
    await expect(recorded).toContainText("$8.00 from Everyday Checking");
    expect((await tool<CardUpload>(client, "get_card_upload", { cardId })).upload.paymentRecorded).toBe(true);

    const transactions = await tool<Payment[]>(client, "get_transactions");
    const payment = transactions.find(transaction => transaction.payee === cardName + " payment");
    expect(payment).toMatchObject({ amountCents: -800, source: "card_payment" });
    expect(payment!.lines.map(({ envelopeId, amountCents }) => ({ envelopeId, amountCents }))).toEqual(
      expect.arrayContaining(ready.categoryTotals.map(({ envelopeId, amountCents }) => ({ envelopeId, amountCents: -amountCents }))),
    );
    expect(payment!.lines).toHaveLength(ready.categoryTotals.length);

    // Restore the independent seeded transaction and card journeys.
    await recorded.getByRole("link", { name: "View in Transactions" }).click();
    await page.getByRole("button", { name: "Edit " + cardName + " payment" }).click();
    const editor = page.getByRole("form", { name: "Edit transaction" });
    await editor.getByRole("button", { name: "Delete", exact: true }).click();
    await editor.getByRole("button", { name: "Confirm delete" }).click();
    await expect(page.getByRole("rowheader", { name: cardName + " payment" })).toHaveCount(0);
    await page.goto("/settings/cards");
    const settingsRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: cardName, exact: true }) });
    await settingsRow.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("form", { name: "Edit card" }).getByRole("button", { name: "Delete" }).click();
    await expect(settingsRow).toHaveCount(0);
  } finally {
    await client.close();
  }
});
