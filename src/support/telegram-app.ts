import type {
  AnyTenantApp,
  ListedPause,
  PausesQuery,
  ResumeOptions,
  ResumeRequest,
} from "@agboss/core";

/** A listing across tenants: how a transport finds the tenant of a pause from its id alone. */
export type AllTenantsQuery = PausesQuery & {
  readonly allTenants: true;
  readonly tenantId?: never;
};

/**
 * What the transport calls on the application: an `App` from `createApp` is one (checked below). `enqueueResume`
 * records an answer and runs nothing: a worker continues the tree, so an answer never waits for a run. `resolve`
 * finds the client, the logger and the clock the application holds.
 */
export interface TelegramApp {
  enqueueResume(request: ResumeRequest, options?: ResumeOptions): Promise<unknown>;
  listPauses(query: AllTenantsQuery): Promise<{ readonly items: readonly ListedPause[] }>;
  resolve: AnyTenantApp["resolve"];
}

/** Fails a listener's start on an application that cannot record an answer for a worker (a core before 0.1.4). */
export function assertQueuesAnswers(app: Partial<TelegramApp>): void {
  if (typeof app.enqueueResume !== "function")
    throw new TypeError(
      "@agboss/telegram: the application has no enqueueResume, so it cannot take answers; use @agboss/core 0.1.4 or newer",
    );
}
