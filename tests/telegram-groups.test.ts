/**
 * A review for a Telegram group, on a real application: whoever answers in that chat is of the group, for Telegram says where
 * the tap or the reply came from; nobody else is, whatever they say.
 */
import {
  Channel,
  Injectable,
  PauseError,
  PauseKind,
  PauseStatus,
  type PauseAssignee,
} from "@agboss/core";
import { findChannelPauses } from "@agboss/core/channel-transport";
import { testWith, type TestApp } from "@agboss/core/testing";
import { days } from "@agboss/core/units";
import { beforeEach, describe, expect, vi } from "vitest";
import {
  TelegramApiClient,
  TelegramChannel,
  TelegramChannelOptions,
  TelegramNoticeMemory,
  TelegramSettings,
  startTelegramPolling,
  telegramWebhookListener,
} from "../src/index.js";
import type { PauseScope } from "../src/update/pause-finder.js";
import { FakeTelegram } from "./support/fake-telegram.js";
import { ReviewTask, askReview, groupApplication } from "./support/group-application.js";
import { approve, reply } from "./support/updates.js";
import { SECRET, SECRET_HEADER } from "./support/world.js";

const DESK = -1_001_234_567_890;
const DEFAULT_CHAT = -1_009_999_999_999;
const ANN = 1001;
const CHANNEL = "review-telegram";
let telegram = new FakeTelegram();

@Channel({
  name: CHANNEL,
  description: "Asks for a review in Telegram",
  target: ReviewTask,
  ttl: days(1),
  deps: [TelegramApiClient, TelegramNoticeMemory, TelegramChannelOptions],
})
class ReviewTelegram extends TelegramChannel {}

@Injectable({ effect: "pure" })
class BotSettings extends TelegramSettings {
  constructor() {
    super({ botToken: telegram.token, fetch: (...call) => telegram.fetch(...call) });
  }
}

@Injectable({ effect: "pure" })
class DeskOptions extends TelegramChannelOptions {
  constructor() {
    super({ chatId: String(DEFAULT_CHAT) });
  }
}

const test = testWith(
  groupApplication(ReviewTelegram, [
    TelegramApiClient,
    TelegramNoticeMemory,
    BotSettings,
    DeskOptions,
  ]),
);
beforeEach(() => {
  telegram = new FakeTelegram();
});

async function asked(
  app: TestApp,
  assignees: readonly PauseAssignee[] | undefined,
  scope: Omit<PauseScope, "channel"> = { allTenants: true },
) {
  expect(await askReview(app, assignees)).toBe("paused");
  const options = { secretToken: SECRET, channel: CHANNEL, ...scope };
  const listener = telegramWebhookListener(app, options);
  const query = { channel: CHANNEL, allTenants: true } as const;
  const { pauseId = "", externalRef = "" } = (await findChannelPauses(app, query)).items[0] ?? {};
  const [chatId = 0, card = 0] = externalRef.split(":").map(Number);
  let updateId = 0;
  const post = (update: object) =>
    listener.statusOf({ headers: { [SECRET_HEADER]: SECRET }, body: JSON.stringify(update) });
  const tapped = (fromId: number, at: number) => {
    const update = approve((updateId += 1), pauseId, fromId, true, card);
    Object.assign(update.callback_query, { message: { message_id: card, chat: { id: at } } });
    return update;
  };
  return {
    chatId,
    tap: (fromId = ANN, at = chatId) => post(tapped(fromId, at)),
    say: (text: string) =>
      post(reply({ updateId: (updateId += 1), fromId: ANN, text, chatId, replyTo: card })),
    isOpen: async () => {
      const { items } = await findChannelPauses(app, { ...query, pauseId });
      return items[0]?.status === PauseStatus.Pending;
    },
    told: async () => {
      await listener.settled();
      return telegram.callsOf("answerCallbackQuery").map((call) => call.params.text);
    },
  };
}

describe("a review for a group is asked in its chat and answered there", () => {
  test("by a tap of anybody in it", async ({ app }) => {
    const ask = await asked(app, [{ group: String(DESK) }]);
    expect(ask.chatId).toBe(DESK);
    expect(await ask.tap()).toBe(200);
    expect(await ask.isOpen()).toBe(false);
    expect(await ask.told()).toStrictEqual(["Recorded."]);
  });

  test("by a reply of anybody in it", async ({ app }) => {
    const ask = await asked(app, [{ group: String(DESK) }]);
    expect(await ask.say("ship it")).toBe(200);
    expect(await ask.isOpen()).toBe(false);
  });

  test("not from another chat, though the button is the card's own", async ({ app }) => {
    const ask = await asked(app, [{ group: String(DESK) }]);
    expect(await ask.tap(ANN, DEFAULT_CHAT)).toBe(200);
    expect(await ask.isOpen()).toBe(true);
    expect(await ask.told()).toStrictEqual(["This button is not valid."]);
  });

  test("the first group's chat gets the card, before a person's and the default one", async ({
    app,
  }) => {
    const ask = await asked(app, [String(ANN), { group: String(DESK) }, { group: "-7" }]);
    expect(ask.chatId).toBe(DESK);
  });

  test("a plain text is a person: the group's id as one makes nobody a member", async ({ app }) => {
    const ask = await asked(app, [String(DESK)]);
    expect(ask.chatId).toBe(DESK);
    expect(await ask.tap()).toBe(200);
    expect(await ask.isOpen()).toBe(true);
    expect(await ask.told()).toStrictEqual(["You may not answer this request."]);
  });

  test("a group by its name fails at the ask: no answer says that name, so nobody could answer", async ({
    app,
  }) => {
    expect(await askReview(app, [{ group: "@refund_desk" }]).catch(() => "failed")).not.toBe(
      "paused",
    );
    expect(telegram.sent).toStrictEqual([]);
  });

  test("an organisation fails at the ask: Telegram names none", async ({ app }) => {
    const review = askReview(app, [{ id: String(ANN), orgId: "acme" }]);
    expect(await review.catch(() => "failed")).not.toBe("paused");
    expect(telegram.sent).toStrictEqual([]);
  });
});

describe("the tenants a bot serves", () => {
  test("with neither tenantId nor allTenants no listener starts: whoever deploys it finds out", async ({
    app,
  }) => {
    await app.ready();
    const scope = { channel: CHANNEL };
    const refused = /^\[channel\.tenant-not-named\]/u;
    expect(() => telegramWebhookListener(app, { secretToken: SECRET, ...scope })).toThrow(refused);
    expect(() => startTelegramPolling(app, scope)).toThrow(refused);
    expect(telegram.calls).toStrictEqual([]);
  });

  test("tenantId answers its own pauses", async ({ app }) => {
    const ask = await asked(app, undefined, { tenantId: "acme" });
    expect(await ask.tap()).toBe(200);
    expect(await ask.isOpen()).toBe(false);
  });

  test("and never another tenant's", async ({ app }) => {
    const ask = await asked(app, undefined, { tenantId: "beta" });
    expect(await ask.tap()).toBe(200);
    expect(await ask.isOpen()).toBe(true);
  });

  test("polling starts when allTenants is set", async ({ app }) => {
    await app.ready();
    const handle = startTelegramPolling(app, { channel: CHANNEL, allTenants: true });
    await expect(handle.stop()).resolves.toBeUndefined();
  });

  test("recordAnswer passes unfrozen actor without groups and empty groups when chatId is absent", async ({
    app,
  }) => {
    await app.ready();
    const { recordAnswer } = await import("../src/update/answer-recorder.js");
    const calls: { actor?: unknown }[] = [];
    const spyApp = {
      ...app,
      enqueueResume: (_request: unknown, options?: { actor?: unknown }) => {
        calls.push({ actor: options?.actor });
        return Promise.resolve({} as never);
      },
    };
    const base = {
      pauseId: "a".repeat(32),
      tenantId: "acme",
      kind: PauseKind.Approval,
      target: "refund-tool-approval",
      channel: CHANNEL,
      status: PauseStatus.Pending,
      askedAt: new Date("2026-01-05T09:00:00.000Z"),
    };
    await recordAnswer(spyApp, base, { reply: "ok" }, { fromId: 1001 }, undefined);
    await recordAnswer(
      spyApp,
      { ...base, assigneeGroups: [String(DESK)] },
      { reply: "ok" },
      { fromId: 1001 },
      undefined,
    );
    expect(Object.isFrozen(calls[0]?.actor)).toBe(false);
    expect(calls[1]?.actor).toStrictEqual({ id: "1001" });
  });

  for (const group of ["undefined", "Stryker was here"]) {
    test(`recordAnswer without chatId never verifies membership in ${group}`, async ({ app }) => {
      const { recordAnswer } = await import("../src/update/answer-recorder.js");
      const chatOf = vi
        .spyOn(TelegramChannelOptions.prototype, "chatOf")
        .mockReturnValueOnce(String(DEFAULT_CHAT));
      try {
        expect(await askReview(app, [{ group }])).toBe("paused");
      } finally {
        chatOf.mockRestore();
      }
      const query = { channel: CHANNEL, allTenants: true } as const;
      const pause = (await findChannelPauses(app, query)).items[0];
      expect(pause).toBeDefined();
      if (pause === undefined) return;
      await expect(
        recordAnswer(app, pause, { decision: { approved: true } }, { fromId: ANN }, undefined),
      ).rejects.toThrow(PauseError.PermissionDenied);
    });
  }
});
