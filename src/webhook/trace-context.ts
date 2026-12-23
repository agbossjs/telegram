import type { IncomingHttpHeaders } from "node:http";
import type { W3CTraceContext } from "@agboss/core";

const textIn = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  const value = headers[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/**
 * The W3C trace context a request came with (#1611): Telegram sends none itself, but a proxy or a collector in front of
 * the webhook may, and the resume then continues that trace. Passed as it came: the core ignores one that is not valid.
 */
export function traceContextOf(headers: IncomingHttpHeaders): W3CTraceContext | undefined {
  const traceparent = textIn(headers, "traceparent");
  if (traceparent === undefined) return undefined;
  const tracestate = textIn(headers, "tracestate");
  return tracestate === undefined ? { traceparent } : { traceparent, tracestate };
}
