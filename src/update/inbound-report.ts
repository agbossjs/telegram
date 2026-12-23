import {
  reportChannelInbound,
  type ChannelInboundOutcome,
  type ChannelInboundTransport,
  type Clock,
} from "@agboss/core";
import { UpdateStatus } from "./update-handler.js";

/** What became of an update, in the core's words for the inbound metric (#1612). */
const INBOUND: Readonly<Record<UpdateStatus, ChannelInboundOutcome>> = {
  [UpdateStatus.Applied]: "accepted",
  [UpdateStatus.Duplicate]: "duplicate",
  [UpdateStatus.Settled]: "ignored",
  [UpdateStatus.Ignored]: "ignored",
  [UpdateStatus.Refused]: "unauthorized",
};

export const inboundOutcomeOf = (status: UpdateStatus): ChannelInboundOutcome => INBOUND[status];

/** One listener's reports to the inbound metric (#1612): where they go, and under what channel and transport. */
export interface InboundSource {
  readonly app: object;
  readonly clock: Clock;
  /** The `@Channel` name; default `"telegram"`. */
  readonly channel: string | undefined;
  readonly transport: Extract<ChannelInboundTransport, "webhook" | "bot-poll">;
}

/**
 * Starts measuring one delivery; the returned function tells the application's meter how it ended, and is called once.
 * Four fields only — the channel, the transport, the outcome, the seconds on the monotonic clock — never a text, an id
 * or a person. Never throws.
 */
export function measureInbound(source: InboundSource): (outcome: ChannelInboundOutcome) => void {
  const { app, clock, channel = "telegram", transport } = source;
  const startedAt = clock.monotonicNow();
  return (outcome) => {
    reportChannelInbound(app, {
      channel,
      transport,
      outcome,
      durationSeconds: Math.max(0, clock.monotonicNow() - startedAt) / 1000,
    });
  };
}
