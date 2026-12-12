/**
 * The `callback_data` of an inline button: `agb:<action>:<22-char base64url pauseId>` (28 bytes), and for a custom
 * choice `agb:c:<id>:<key>`. Telegram allows 64 bytes; the pause's 128-bit id is the whole binding — a tenant, an
 * execution or a decision never travels in the button, so none can be forged by editing it.
 */
export enum CallbackAction {
  Approve = "a",
  Reject = "r",
  Choice = "c",
}

export interface CallbackData {
  readonly action: CallbackAction;
  /** The pause's id, 32 lower-case hex characters. */
  readonly pauseId: string;
  /** The custom choice's key; only with `CallbackAction.Choice`. */
  readonly key?: string;
}

export const CALLBACK_DATA_LIMIT = 64;
const PREFIX = "agb";
const HEX_ID = /^[0-9a-f]{32}$/;
/** The longest key: what is left of 64 bytes after `agb:c:<22>:`. */
const KEY = /^[A-Za-z0-9_-]{1,35}$/;
const ACTIONS: ReadonlyMap<string, CallbackAction> = new Map(
  Object.values(CallbackAction).map((action) => [action as string, action]),
);

/** Whether `key` may name a custom choice. */
export const isChoiceKey = (key: string): boolean => KEY.test(key);

/** The button's `callback_data`; throws for an id that is not 128 bits of hex or a key that is not allowed. */
export function encodeCallback(data: CallbackData): string {
  if (!HEX_ID.test(data.pauseId)) throw new Error("callback: a pause id is 32 hex characters");
  const packed = Buffer.from(data.pauseId, "hex").toString("base64url");
  const head = `${PREFIX}:${data.action}:${packed}`;
  if (data.action !== CallbackAction.Choice) return head;
  if (data.key === undefined || !KEY.test(data.key))
    throw new Error("callback: a choice key is 1-35 of A-Za-z0-9_-");
  return `${head}:${data.key}`;
}

/**
 * The pause id a packed (base64url) one spells; `undefined` unless it is the one canonical spelling of 128 bits (a
 * wrong length, a character outside base64url and the 2 spare bits of the last one all change the re-encoded text).
 */
function unpacked(packed: string | undefined): string | undefined {
  if (packed === undefined) return undefined;
  const pauseId = Buffer.from(packed, "base64url").toString("hex");
  // the last base64 character carries 2 spare bits: a non-canonical spelling is a forgery of another text
  const isCanonical = Buffer.from(pauseId, "hex").toString("base64url") === packed;
  return isCanonical && HEX_ID.test(pauseId) ? pauseId : undefined;
}

/** The button's data once its prefix, action and id are read: a choice has its key, every other action has none. */
function withKey(
  action: CallbackAction,
  pauseId: string,
  key: string | undefined,
): CallbackData | undefined {
  if (action !== CallbackAction.Choice) return key === undefined ? { action, pauseId } : undefined;
  return key !== undefined && KEY.test(key) ? { action, pauseId, key } : undefined;
}

/** The `agb:<action>:<id>[:<key>]` text one of our buttons carries; `undefined` for anything else (fail closed). */
export function decodeCallback(text: string): CallbackData | undefined {
  const [prefix, name, packed, key, ...rest] = text.split(":");
  const action = ACTIONS.get(String(name));
  const pauseId = unpacked(packed);
  if (prefix !== PREFIX || rest.length > 0 || action === undefined || pauseId === undefined)
    return undefined;
  return withKey(action, pauseId, key);
}
