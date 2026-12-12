import { beforeEach, describe, expect, it, vi } from "vitest";
import { amex } from "@/lib/transformers/amex";
import { fileTooLarge, MAX_EXPORT_BYTES } from "@/lib/upload-limit";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ session: vi.fn(), save: vi.fn() }));
vi.mock("@/server/env", () => ({ getServerConfig: () => ({ BETTER_AUTH_URL: "http://localhost:3000" }) }));
vi.mock("@/server/session", () => ({ getSettingsSession: mocks.session }));
vi.mock("@/server/run-operations", () => ({ setRowsEnvelope: mocks.save }));

const origin = "http://localhost:3000";
const params = { params: Promise.resolve({ id: "example-card" }) };
const validJson = JSON.stringify({ rowIds: ["row-a"], envelopeId: "groceries" });

function request(body: string, requestOrigin = origin) {
  return new Request(origin, {
    method: "POST",
    headers: { origin: requestOrigin, "content-type": "application/json" },
    body,
  });
}

beforeEach(() => {
  mocks.session.mockReset().mockResolvedValue({ user: {} });
  mocks.save.mockReset().mockResolvedValue({ ok: true });
});

describe("bulk category transport", () => {
  it("passes all row IDs from a near-limit export to the atomic save in one request", async () => {
    const header = "Date,Description,Amount\n";
    const row = "01/01/2000,,0\n";
    const csv = header + row.repeat(Math.floor((MAX_EXPORT_BYTES - header.length) / row.length));
    expect(fileTooLarge(Buffer.byteLength(csv))).toBe(false);
    const imported = amex(csv);
    if (imported.kind !== "rows") throw new Error("Expected the synthetic export to parse");
    const rowIds = imported.rows.map(({ position }) => `12345678-1234-4000-8000-${position.toString(16).padStart(12, "0")}`);
    const envelopeId = "12345678-1234-4000-8000-000000000000";
    const body = JSON.stringify({ rowIds, envelopeId });
    expect(Buffer.byteLength(body)).toBeGreaterThan(1024 * 1024);

    expect((await POST(request(body), params)).status).toBe(204);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("example-card", rowIds, envelopeId);
  });

  it.each(["https://foreign.example.invalid", "null"])("rejects origin %s before reading the body or session", async (requestOrigin) => {
    const incoming = request(validJson, requestOrigin);
    expect((await POST(incoming, params)).status).toBe(403);
    expect(incoming.bodyUsed).toBe(false);
    expect(mocks.session).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("requires an allowlisted session before reading the body", async () => {
    mocks.session.mockResolvedValueOnce(null);
    const incoming = request(validJson);
    expect((await POST(incoming, params)).status).toBe(401);
    expect(incoming.bodyUsed).toBe(false);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it.each(["{", '{"rowIds":["row-a",42],"envelopeId":"groceries"}'])("rejects malformed input %s", async (body) => {
    expect((await POST(request(body), params)).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("rejects an oversized declared body before reading it", async () => {
    const incoming = request(validJson);
    incoming.headers.set("content-length", String(3 * 1024 * 1024));
    expect((await POST(incoming, params)).status).toBe(413);
    expect(incoming.bodyUsed).toBe(false);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("caps streamed bytes even when the declared size is small", async () => {
    const cancel = vi.fn();
    const size = 1024 * 1024;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let chunk = 0; chunk < 3; chunk++) controller.enqueue(new Uint8Array(size));
      },
      cancel,
    });
    const options: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { origin, "content-type": "application/json", "content-length": "10" },
      body: stream,
      duplex: "half",
    };
    expect((await POST(new Request(origin, options), params)).status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
