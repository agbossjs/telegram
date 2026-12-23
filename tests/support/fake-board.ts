import { PauseError, PauseKind, PauseRespondent, PauseStatus } from "@agboss/core";
import type { ListedPause, ResumeOptions, ResumeRequest } from "@agboss/core";
import type { AllTenantsQuery } from "../../src/support/telegram-app.js";

/** What a test says of a pause it opens. */
export interface BoardPause {
  readonly pauseId: string;
  readonly tenantId: string;
  readonly externalRef?: string;
  /** The `@Channel` it was asked through; default `refund-telegram`. */
  readonly channel?: string;
}

/** One `enqueueResume` as the application saw it. */
export interface SeenAnswer {
  readonly request: ResumeRequest;
  readonly options: ResumeOptions | undefined;
}

/**
 * The application's side of the pauses, as the core answers: the pauses by id and by external reference, `Closed` for a
 * second answer, `UnknownPause` for another tenant's, `PermissionDenied` for an actor it was told to refuse.
 */
export class FakeBoard {
  readonly seen: SeenAnswer[] = [];
  readonly listings: AllTenantsQuery[] = [];
  readonly #open = new Map<string, BoardPause>();
  readonly #refused = new Set<string>();
  #gate: Promise<void> | undefined;
  #failures = 0;
  #failure: Error | undefined;

  #listFailures = 0;

  /** Holds every answer until the returned function is called (an answer in flight). */
  hold(): () => void {
    let release: () => void = () => undefined;
    this.#gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  /** The next `times` listings fail (the store is down). */
  failListings(times: number): void {
    this.#listFailures = times;
  }

  /** The next `times` answers throw `error` (an outage). */
  fail(error: Error, times = 1): void {
    this.#failure = error;
    this.#failures = times;
  }

  open(pause: BoardPause): void {
    this.#open.set(pause.pauseId, pause);
  }

  refuse(actorId: string): void {
    this.#refused.add(actorId);
  }

  /** The answers that were recorded, in order. */
  readonly answered: SeenAnswer[] = [];

  listPauses(query: AllTenantsQuery): Promise<{ items: ListedPause[] }> {
    this.listings.push(query);
    if (this.#listFailures > 0) {
      this.#listFailures -= 1;
      return Promise.reject(new Error("store down"));
    }
    const found = [...this.#open.values()].filter(
      (one) =>
        (query.pauseId === undefined || one.pauseId === query.pauseId) &&
        (query.externalRef === undefined || one.externalRef === query.externalRef),
    );
    return Promise.resolve({ items: found.map(listed) });
  }

  async enqueueResume(request: ResumeRequest, options?: ResumeOptions): Promise<unknown> {
    this.seen.push({ request, options });
    await this.#gate;
    if (this.#failure !== undefined && this.#failures > 0) {
      this.#failures -= 1;
      throw this.#failure;
    }
    const refusal = this.#refusalOf(request, options);
    if (refusal !== undefined) throw refusal;
    this.#open.delete(request.pauseId);
    this.answered.push({ request, options });
    return {};
  }

  /** Why the core would refuse this answer; `undefined` when it records it. */
  #refusalOf(request: ResumeRequest, options?: ResumeOptions): Error | undefined {
    const actor: unknown = options === undefined ? undefined : Reflect.get(options, "actor");
    const id: unknown =
      typeof actor === "object" && actor !== null ? Reflect.get(actor, "id") : undefined;
    if (this.#open.get(request.pauseId)?.tenantId !== options?.tenantId)
      return new PauseError.UnknownPause({ message: "no such pause" });
    if (typeof id !== "string" || this.#refused.has(id))
      return new PauseError.PermissionDenied({ message: "refused" });
    return undefined;
  }
}

const listed = (pause: BoardPause): ListedPause => ({
  pauseId: pause.pauseId,
  pauseKey: `key-${pause.pauseId.slice(0, 6)}`,
  tenantId: pause.tenantId,
  kind: PauseKind.Approval,
  respondent: PauseRespondent.Delegate,
  step: "clerk-agent",
  target: "refund-tool-approval",
  channel: pause.channel ?? "refund-telegram",
  input: { amount: 10 },
  toolCall: { callId: "call-1", tool: "refund" },
  trail: [],
  childExecutionId: undefined,
  itemIndex: undefined,
  status: PauseStatus.Pending,
  rootExecutionId: "root-1",
  threadId: "thread-1",
  askedAt: new Date("2026-01-05T09:00:00.000Z"),
  ...(pause.externalRef === undefined ? {} : { externalRef: pause.externalRef }),
});
