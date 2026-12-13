# CLAUDE.md — @agboss/telegram

AGBoss's Telegram transport (agbossjs/telegram#1): a `@Channel` half that sends a pause as a card with inline
buttons and keeps it current, and two ways back in — a signed webhook and NAT-free `getUpdates` polling — that
answer the pause with `app.resume` as the person Telegram verified. Plain HTTPS to the Bot API; no `telegraf`, no
`grammy`. `@agboss/core` is an exact-pinned peer dependency (`0.1.3`), never a runtime dependency.

## Stack

TypeScript strict, ESM, Node 22+ · Vitest on fakes only (no network, no Docker: a fake Bot API as a `fetch`, a fake
board of pauses, a fake slot store, the core's `VirtualClock`) · Stryker on the two money-path shards.

## Commands

- `npm run check:static` — root allowlist, format, suppressions (budget 0), lint, types, knip.
- `npx vitest run --maxWorkers=2` — the tests.
- `MUTATION_SHARD=<auth|offset> npm run test:mutation` — Stryker on one shard of `scripts/mutation-shards.mjs`.

## Architecture

- `src/codec/callback-data.ts` — `agb:<a|r|c>:<22-char base64url pauseId>[:<key>]`, at most 64 bytes. It decodes
  only the exact text it writes (a non-canonical base64 spelling is a different text, refused).
- `src/client/` — `TelegramSettings` (the token lives in a private field: no JSON, no `inspect`, no error shows it),
  `TelegramApiClient` (`@Injectable`, `Retry-After` on the clock), `bot-methods.ts` (send, edit — `message is not
modified` is success —, answer a callback).
- `src/update/` — `TelegramUpdateHandler`: what an update does to a pause, shared by the webhook and the poller. The
  tenant comes from `app.listPauses({ allTenants: true, pauseId })`, never from the button; the decision from the
  action; the actor from `from.id`. An `update_id` handled before is `Settled` with no call.
- `src/channel/` — `TelegramChannel` (not decorated: a project subclasses it under `@Channel`),
  `TelegramNoticeMemory` (bounded per-pod `deliveryId` set and, for a replacing `send` only, a pauseId → message map, `@AllowInProcessState`). Notices find their card by `event.externalRef`, never by memory.
- `src/webhook/` — `SecretToken` (SHA-256 both sides, `timingSafeEqual`; absent, repeated or wrong is `401`),
  `telegramWebhookListener` (secret before body, body limit, then the handler).
- `src/polling/` — `LeaderLease` (`telegram:poller:<SHA-256(token)[0..16]>`, 15 s lease, renewed every 5 s) and
  `TelegramPoller`: poll only while holding the lease; `offset = update_id + 1` goes out only after the update is
  handled; stop confirms the offset, aborts the long poll and frees the slot.

## Rules

- Never log or put in an error: the bot token, the webhook secret, a message body, a callback's data, a pause id.
- Only `@agboss/core`'s public entries; when a seam is missing, report it on the issue (no hacks).
- One class per file, files under 200 lines, no `any`, no suppressions (budget 0). Time only from the `Clock`.
