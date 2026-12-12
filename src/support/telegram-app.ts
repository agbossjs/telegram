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
 * What the transport calls on the application: an `App` from `createApp` is one (checked below), and so is the
 * contract suite's fake. `resolve` finds the client, the logger and the clock the application holds.
 */
export interface TelegramApp {
  resume(request: ResumeRequest, options?: ResumeOptions): Promise<unknown>;
  listPauses(query: AllTenantsQuery): Promise<{ readonly items: readonly ListedPause[] }>;
  resolve: AnyTenantApp["resolve"];
}
