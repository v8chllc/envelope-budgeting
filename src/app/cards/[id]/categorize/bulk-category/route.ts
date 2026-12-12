import { z } from "zod";
import { MAX_EXPORT_BYTES } from "@/lib/upload-limit";
import { getServerConfig } from "@/server/env";
import { setRowsEnvelope } from "@/server/run-operations";
import { getSettingsSession } from "@/server/session";

// The shortest accepted transaction line has a 10-byte date, two commas, a
// one-byte amount and a newline. A JSON UUID with quotes and comma uses 39
// bytes. Allow for the final line without a newline and the JSON fields.
const maxBodyBytes = Math.floor((MAX_EXPORT_BYTES + 1) / 14) * 39 + 256;
const selection = z.object({ rowIds: z.array(z.string()), envelopeId: z.string() });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(getServerConfig().BETTER_AUTH_URL).origin) return new Response(null, { status: 403 });
  if (!await getSettingsSession()) return new Response(null, { status: 401 });
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return new Response(null, { status: 415 });
  }
  if (Number(request.headers.get("content-length")) > maxBodyBytes) return new Response(null, { status: 413 });

  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  let decoded: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    decoded = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    return new Response(null, { status: 400 });
  } finally {
    reader.releaseLock();
  }

  const parsed = selection.safeParse(decoded);
  if (!parsed.success) return new Response(null, { status: 400 });
  const { id } = await params;
  const result = await setRowsEnvelope(id, parsed.data.rowIds, parsed.data.envelopeId);
  if (!result) return new Response(null, { status: 401 });
  return new Response(null, { status: "ok" in result ? 204 : 404 });
}
