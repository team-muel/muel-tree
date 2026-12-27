import { z } from "zod";
import { NextResponse } from "next/server";

// Only opaque application UUIDs, not Discord snowflakes or provider IDs.
// This record is a request for scope review, never proof of consent.
const opaqueId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
export const admissionSchema = z.object({
  jobId: opaqueId,
  tenantKind: z.enum(["server", "user", "operator"]),
  tenantId: opaqueId,
  sourceId: opaqueId,
  sourceRevision: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type BatchAdmission = z.infer<typeof admissionSchema>;

export const privateJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function boundedJson(request: Request | Response, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes || !request.body) {
    await request.body?.cancel().catch(() => undefined);
    throw new Error("invalid body");
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error("invalid body");
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
