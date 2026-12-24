import type { AnyTenantApp, ResumeOptions, ResumeRequest } from "@agboss/core";

/**
 * What the transport calls on the application: an `App` from `createApp` is one (checked below). `enqueueResume`
 * records an answer and runs nothing: a worker continues the tree, so an answer never waits for a run. `resolve`
 * finds the client, the logger and the clock the application holds. Give a listener that very application, not an object
 * that wraps it: the core finds a message's pause (`findChannelPauses`) by the instance.
 */
export interface TelegramApp {
  enqueueResume(request: ResumeRequest, options?: ResumeOptions): Promise<unknown>;
  resolve: AnyTenantApp["resolve"];
}
