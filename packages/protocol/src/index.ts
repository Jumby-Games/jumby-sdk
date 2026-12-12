export const BRIDGE_CHANNEL = "jumby" as const;
export const PROTOCOL_VERSION = 1 as const;
export const SDK_MAJOR_VERSION = 1 as const;

export function isProtocolCompatible(version: unknown): version is typeof PROTOCOL_VERSION {
  return version === PROTOCOL_VERSION;
}

export function isSdkCompatible(version: unknown): version is string {
  return isReleaseVersion(version) && version.split(".")[0] === String(SDK_MAJOR_VERSION);
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface BridgeError {
  readonly code: string;
  readonly message: string;
}

export interface SessionContext {
  readonly gameId: string;
  readonly sessionId: string;
  readonly player?: {
    readonly id: string;
    readonly displayName?: string;
  };
  readonly locale?: string;
}

type GameSignal = "game.ready" | "game.start" | "game.pause" | "game.resume" | "game.over" | "game.restart";

export type GameLifecycleEvent =
  | { [Type in GameSignal]: { type: Type } }[GameSignal]
  | { type: "game.error"; error: BridgeError };

export type ShellLifecycleEvent = Extract<GameLifecycleEvent, { type: "game.pause" | "game.resume" | "game.error" }>;

export interface BridgeOperations {
  "analytics.track": {
    params: { name: string; properties?: Record<string, JsonValue> };
    result: null;
  };
  "ads.showRewarded": {
    params: null;
    result: { completed: boolean };
  };
  "save.get": {
    params: { key: string };
    result: { found: false } | { found: true; value: JsonValue };
  };
  "save.set": {
    params: { key: string; value: JsonValue };
    result: null;
  };
}

export type BridgeMethod = keyof BridgeOperations;
export type BridgeCapability = BridgeMethod;

export interface BridgeEnvelope {
  channel: typeof BRIDGE_CHANNEL;
  protocolVersion: typeof PROTOCOL_VERSION;
}

export type InitializeMessage = BridgeEnvelope & {
  type: "sdk.initialize";
  requestId: string;
  gameId: string;
  sdkVersion: string;
};

export type InitializeResult = BridgeEnvelope & {
  type: "shell.initialize.result";
  requestId: string;
} & (
  | { ok: true; session: SessionContext; capabilities: readonly string[] }
  | { ok: false; error: BridgeError }
);

export type BridgeRequest = {
  [M in BridgeMethod]: BridgeEnvelope & {
    type: "sdk.request";
    requestId: string;
    sessionId: string;
    method: M;
    params: BridgeOperations[M]["params"];
  };
}[BridgeMethod];

export type BridgeResponse = {
  [M in BridgeMethod]: BridgeEnvelope & {
    type: "shell.response";
    requestId: string;
    sessionId: string;
    method: M;
  } & ({ ok: true; result: BridgeOperations[M]["result"] } | { ok: false; error: BridgeError });
}[BridgeMethod];

export type GameToShellMessage =
  | InitializeMessage
  | (BridgeEnvelope & { type: "sdk.lifecycle"; sessionId: string; event: GameLifecycleEvent })
  | BridgeRequest;

export type ShellToGameMessage =
  | InitializeResult
  | (BridgeEnvelope & { type: "shell.lifecycle"; sessionId: string; event: ShellLifecycleEvent })
  | BridgeResponse;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isReleaseVersion(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value);
}

export function isBridgeError(value: unknown): value is BridgeError {
  return isRecord(value) && isNonemptyString(value.code) && isNonemptyString(value.message);
}

function isSessionContext(value: unknown): value is SessionContext {
  return isRecord(value) && isNonemptyString(value.gameId) && isNonemptyString(value.sessionId) &&
    (value.locale === undefined || isNonemptyString(value.locale)) &&
    (value.player === undefined || (isRecord(value.player) && isNonemptyString(value.player.id) &&
      (value.player.displayName === undefined || isNonemptyString(value.player.displayName))));
}

export function isGameLifecycleEvent(value: unknown): value is GameLifecycleEvent {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "game.ready":
    case "game.start":
    case "game.pause":
    case "game.resume":
    case "game.over":
    case "game.restart":
      return true;
    case "game.error":
      return isBridgeError(value.error);
    default:
      return false;
  }
}

function isShellLifecycleEvent(value: unknown): value is ShellLifecycleEvent {
  return isRecord(value) && (value.type === "game.pause" || value.type === "game.resume" ||
    (value.type === "game.error" && isBridgeError(value.error)));
}

function isDenseArray(value: unknown, isItem: (item: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === value.length &&
    keys.every((key, index) => key === String(index) && isItem(value[index]));
}

function isJsonValue(value: unknown): value is JsonValue {
  const ancestors = new Set<object>();
  const validated = new WeakMap<object, number>();
  function visit(item: unknown, depth: number): boolean {
    if (item === null || typeof item === "boolean" || typeof item === "string") return true;
    if (typeof item === "number") return Number.isFinite(item);
    if (depth >= 64 || !(isRecord(item) || Array.isArray(item)) || ancestors.has(item)) return false;
    if ((validated.get(item) ?? -1) >= depth) return true;
    ancestors.add(item);
    const valid = Array.isArray(item)
      ? isDenseArray(item, (entry) => visit(entry, depth + 1))
      : Object.values(item).every((entry) => visit(entry, depth + 1));
    ancestors.delete(item);
    if (valid) validated.set(item, depth);
    return valid;
  }
  return visit(value, 0);
}

function isBridgeMethod(value: unknown): value is BridgeMethod {
  return value === "analytics.track" || value === "ads.showRewarded" ||
    value === "save.get" || value === "save.set";
}

function isRequestParams(method: BridgeMethod, value: unknown): boolean {
  switch (method) {
    case "analytics.track":
      return isRecord(value) && isNonemptyString(value.name) &&
        (value.properties === undefined || (isRecord(value.properties) && isJsonValue(value.properties)));
    case "ads.showRewarded":
      return value === null;
    case "save.get":
      return isRecord(value) && isNonemptyString(value.key);
    case "save.set":
      return isRecord(value) && isNonemptyString(value.key) && isJsonValue(value.value);
  }
}

function isResponseResult(method: BridgeMethod, value: unknown): boolean {
  switch (method) {
    case "analytics.track":
    case "save.set":
      return value === null;
    case "ads.showRewarded":
      return isRecord(value) && typeof value.completed === "boolean";
    case "save.get":
      return isRecord(value) && (value.found === false || (value.found === true && isJsonValue(value.value)));
  }
}

function isEnvelope(value: unknown): value is Record<string, unknown> & BridgeEnvelope {
  return isRecord(value) && value.channel === BRIDGE_CHANNEL && isProtocolCompatible(value.protocolVersion);
}

export function isGameToShellMessage(value: unknown): value is GameToShellMessage {
  if (!isEnvelope(value)) return false;
  switch (value.type) {
    case "sdk.initialize":
      return isNonemptyString(value.requestId) && isNonemptyString(value.gameId) && isReleaseVersion(value.sdkVersion);
    case "sdk.lifecycle":
      return isNonemptyString(value.sessionId) && isGameLifecycleEvent(value.event);
    case "sdk.request":
      return isNonemptyString(value.requestId) && isNonemptyString(value.sessionId) &&
        isBridgeMethod(value.method) && isRequestParams(value.method, value.params);
    default:
      return false;
  }
}

export function isShellToGameMessage(value: unknown): value is ShellToGameMessage {
  if (!isEnvelope(value)) return false;
  switch (value.type) {
    case "shell.initialize.result":
      return isNonemptyString(value.requestId) && ((value.ok === true && isSessionContext(value.session) &&
        isDenseArray(value.capabilities, isNonemptyString)) ||
        (value.ok === false && isBridgeError(value.error)));
    case "shell.lifecycle":
      return isNonemptyString(value.sessionId) && isShellLifecycleEvent(value.event);
    case "shell.response":
      return isNonemptyString(value.requestId) && isNonemptyString(value.sessionId) &&
        isBridgeMethod(value.method) && ((value.ok === true && isResponseResult(value.method, value.result)) ||
        (value.ok === false && isBridgeError(value.error)));
    default:
      return false;
  }
}
