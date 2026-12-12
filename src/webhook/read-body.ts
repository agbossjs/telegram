import type { IncomingMessage } from "node:http";

const DEFAULT_LIMIT = 256 * 1024;

/** The request's body as text; `undefined` once it passes `limit` bytes (the rest is not read). */
export async function readBody(
  req: IncomingMessage,
  limit = DEFAULT_LIMIT,
): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += part.length;
    if (size > limit) return undefined;
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}
