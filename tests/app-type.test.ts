import { describe, expect, it } from "vitest";
import type { AnyTenantApp } from "@agboss/core";
import type { TelegramApp } from "../src/support/telegram-app.js";

describe("an application of createApp is what the transport takes", () => {
  it("AnyTenantApp is a TelegramApp (checked by the compiler)", () => {
    const asTransportApp = (app: AnyTenantApp): TelegramApp => app;
    expect(typeof asTransportApp).toBe("function");
  });
});
