/**
 * The mutation shards of this package (agbossjs/agboss#1213, as agbossjs/mysql's): each the money-path
 * modules it mutates and the tests that must kill them. Read by `stryker.config.mjs` (what to mutate) and
 * `vitest.mutation.config.ts` (what to run); `MUTATION_SHARD` picks one. No server is needed: the Bot API,
 * the pauses and the slot store are fakes in `tests/support`.
 * `timeoutMS`: 3 x the shard's dry-run overhead, 60 s at least (agbossjs/agboss#1367).
 */
export const SHARDS = {
  // who may answer: the webhook's secret token (constant time, fail closed), the request's order of checks,
  // the body limit, and the button's data that names a pause (what a forged button must not pass)
  auth: {
    timeoutMS: 60_000,
    mutate: [
      "src/webhook/secret-token.ts",
      "src/webhook/telegram-webhook.ts",
      "src/webhook/read-body.ts",
      "src/support/in-flight.ts",
      "src/support/public-chats.ts",
      "src/support/telegram-app.ts",
      "src/webhook/trace-context.ts",
      "src/codec/callback-data.ts",
      "src/update/update-handler.ts",
      "src/update/pause-finder.ts",
      "src/update/answer-refusal.ts",
      "src/update/answer-recorder.ts",
      "src/update/not-possible-now-error.ts",
      "src/update/failed-answers.ts",
      "src/update/person-teller.ts",
      "src/update/inbound-report.ts",
      "src/update/telegram-update.ts",
      "src/update/typed-text.ts",
      "src/support/error-code.ts",
    ],
    tests: [
      "tests/telegram-security.test.ts",
      "tests/telegram-replies.test.ts",
      "tests/telegram-binding.test.ts",
      "tests/telegram-handler.test.ts",
      "tests/telegram-answers.test.ts",
      "tests/telegram-mount.test.ts",
      "tests/telegram-inbound-report.test.ts",
      "tests/update-parse.test.ts",
      "tests/typed-text.test.ts",
      "tests/callback-data.test.ts",
      "tests/telegram-groups.test.ts",
      "tests/telegram-public-chats.test.ts",
      "tests/telegram-not-now.test.ts",
      "tests/telegram-held-update.test.ts",
      "tests/telegram-channel.contract.test.ts",
    ],
  },
  // the offset and the single leader: the slot's lease and renewals, the loop that confirms an update
  // only after it is handled, retries, duplicates and the notices' once-per-delivery
  offset: {
    timeoutMS: 60_000,
    mutate: [
      "src/polling/*.ts",
      "src/update/bounded-map.ts",
      "src/channel/telegram-notice-memory.ts",
      "src/channel/telegram-channel.ts",
      "src/channel/telegram-channel-options.ts",
      "src/channel/card.ts",
      "src/channel/card-text.ts",
      "src/channel/missing-input.ts",
      "src/channel/status.ts",
    ],
    tests: [
      "tests/telegram-polling.test.ts",
      "tests/telegram-offset.test.ts",
      "tests/telegram-held-update.test.ts",
      "tests/telegram-not-now.test.ts",
      "tests/telegram-groups.test.ts",
      "tests/telegram-inbound-report.test.ts",
      "tests/telegram-channel.test.ts",
      "tests/telegram-card.test.ts",
      "tests/telegram-channel.contract.test.ts",
    ],
  },
};

/** The shard `MUTATION_SHARD` names (default `auth`); a name of none fails. */
export function chosenShard() {
  const name = process.env.MUTATION_SHARD ?? "auth";
  const shard = SHARDS[name];
  if (shard === undefined)
    throw new Error(`MUTATION_SHARD: "${name}" is none of ${Object.keys(SHARDS).join(", ")}`);
  return { name, ...shard };
}
