import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getServerConfig } from "@/server/env";
import { authenticateMcpKey } from "@/server/mcp-keys-db";
import { createReadMcpServer } from "@/server/mcp-read-tools";
import { registerWriteTools } from "@/server/mcp-write-tools";

export const runtime = "nodejs";

function errorResponse(status: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }, {
    status, headers: { ...headers, "Cache-Control": "no-store" },
  });
}

async function handleMcp(request: Request) {
  try {
    // Browser Origins must be canonical; an absent Origin is valid for CLI clients.
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== new URL(getServerConfig().BETTER_AUTH_URL).origin) {
      return errorResponse(403, "Forbidden origin.");
    }

    const authorization = request.headers.get("authorization");
    const key = authorization?.match(/^Bearer ([0-9a-f]{64})$/i)?.[1] ?? null;
    const identity = await authenticateMcpKey(key);
    if (!identity) return errorResponse(401, "Authentication required.", { "WWW-Authenticate": "Bearer" });

    // No persistent sessions or standalone event stream are needed for tools.
    if (request.method !== "POST") return errorResponse(405, "Method not allowed.", { Allow: "POST" });

    const server = createReadMcpServer(identity.userId);
    registerWriteTools(server, identity.userId, identity.keyId);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      response.headers.set("Cache-Control", "no-store");
      return response;
    } finally {
      await server.close();
    }
  } catch {
    return errorResponse(500, "Unable to process MCP request.");
  }
}

export const POST = handleMcp;
export const GET = handleMcp;
export const DELETE = handleMcp;
