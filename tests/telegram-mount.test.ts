import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { telegramWebhookListener } from "../src/webhook/telegram-webhook.js";
import { approve } from "./support/updates.js";
import { CHANNEL, PAUSE_A, SECRET, SECRET_HEADER, World } from "./support/world.js";

/** The node listener `@agboss/core/http` mounts (agbossjs/agboss#1617). */
interface Mountable {
  readonly kind: "node-http";
  readonly handle: (req: IncomingMessage, res: ServerResponse) => unknown;
  readonly settled?: () => Promise<void>;
}

describe("the listener as @agboss/core/http mounts it", () => {
  it("is a node-http listener that works taken apart, as an adapter may", async () => {
    const world = new World();
    world.board.open({ pauseId: PAUSE_A, tenantId: "tenant-1", externalRef: "100:101" });
    const mounted: Mountable = telegramWebhookListener(world.instance().app, {
      secretToken: SECRET,
      channel: CHANNEL,
    });
    const { kind, handle, settled } = mounted;
    expect(kind).toBe("node-http");
    const server = createServer(handle);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const answer = await fetch(`http://127.0.0.1:${String(port)}`, {
        method: "POST",
        headers: { [SECRET_HEADER]: SECRET },
        body: JSON.stringify(approve(1, PAUSE_A)),
      });
      expect(answer.status).toBe(200);
      await settled?.();
      expect(world.board.answered).toHaveLength(1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
