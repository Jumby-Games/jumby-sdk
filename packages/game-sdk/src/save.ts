import { MAX_COMPRESSED_SAVE_BYTES, isIdentifier, isJsonValue, isSaveEntries, isSchemaVersion, type JsonValue, type SaveEntry } from "@jumby/protocol";
import { gzipSync, strToU8 } from "fflate";
import { JumbyError } from "./error";
import type { Jumby } from "./index";

export { MAX_COMPRESSED_SAVE_BYTES } from "@jumby/protocol";

export interface SaveOptions {
  schemaVersion?: number;
  migrate?(value: JsonValue, fromVersion: number, toVersion: number): JsonValue | Promise<JsonValue>;
}

const memory = new Map<string, Record<string, SaveEntry>>();
const queues = new Map<string, Promise<void>>();
const memoryOnly = new Set<string>();
const empty = (): Record<string, SaveEntry> => Object.create(null);
const SAVE_TIMEOUT_MS = 10_000;
type CheckActive = () => void;

function serialize<T>(key: string, action: (checkActive: CheckActive) => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const timeout = new JumbyError("TIMEOUT", "The save operation timed out.");
  const expiresAt = Date.now() + SAVE_TIMEOUT_MS;
  let expired = false;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(timeout);
    }, SAVE_TIMEOUT_MS);
  });
  const checkActive = () => {
    expired ||= Date.now() >= expiresAt;
    if (expired) throw timeout;
  };
  const next = previous.then(() => {
    checkActive();
    return action(checkActive);
  });
  const result = Promise.race([next, deadline]).finally(() => clearTimeout(timer));
  // An expired waiter still cannot release the queue ahead of its predecessor.
  const done = previous.then(() => result.then(() => {}, () => {}));
  queues.set(key, done);
  void done.then(() => {
    if (queues.get(key) === done) queues.delete(key);
  });
  return result;
}

function checkKey(key: string) {
  if (!isIdentifier(key)) throw new JumbyError("INVALID_SAVE_KEY", "A save key must be a 1–80 character identifier.");
}

function encodeValue(value: JsonValue): JsonValue {
  if (!isJsonValue(value)) throw new JumbyError("INVALID_SAVE_VALUE", "Save values must be JSON-compatible.");
  const json = JSON.stringify(value);
  if (gzipSync(strToU8(json)).length > MAX_COMPRESSED_SAVE_BYTES) {
    throw new JumbyError("SAVE_TOO_LARGE", "A saved value cannot exceed 1 MB when compressed.");
  }
  return JSON.parse(json) as JsonValue;
}

function readLocal(scope: string): Record<string, SaveEntry> {
  if (memoryOnly.has(scope) || typeof window === "undefined") return memory.get(scope) ?? empty();
  try {
    const json = window.localStorage.getItem(scope);
    if (json !== null) {
      const data: unknown = JSON.parse(json);
      if (isSaveEntries(data)) return Object.assign(empty(), data);
    }
    return empty();
  } catch {
    memoryOnly.add(scope);
  }
  return memory.get(scope) ?? empty();
}

function writeLocal(scope: string, entries: Record<string, SaveEntry>) {
  memory.set(scope, entries);
  if (memoryOnly.has(scope)) return;
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(scope, JSON.stringify(entries));
  } catch {
    memoryOnly.add(scope);
  }
}

export function createSave(sdk: Jumby) {
  let version = 1;
  let migrate: SaveOptions["migrate"];
  let localOnly = false;
  let remoteActive = false;
  const configure = (options?: SaveOptions) => {
    const candidate = options?.schemaVersion ?? 1;
    if (!isSchemaVersion(candidate)) throw new JumbyError("INVALID_SAVE_VERSION", "Save schemaVersion must be a positive 32-bit integer.");
    version = candidate;
    migrate = options?.migrate;
    localOnly = false;
    remoteActive = false;
  };
  const scope = () => {
    if (!sdk.gameId) throw new JumbyError("NOT_INITIALIZED", "Initialize the SDK before accessing saves.");
    return `jumby:save:${JSON.stringify([sdk.gameId, sdk.session?.profile?.playerId ?? sdk.session?.player?.id ?? null])}`;
  };
  // A single store needs all four operations to avoid splitting reads and writes.
  const useShell = () => !localOnly &&
    (["save.get", "save.set", "save.delete", "save.getAll"] as const).every((method) => sdk.hasCapability(method));
  async function store<T>(checkActive: CheckActive, remote: () => Promise<T>, local: () => T): Promise<T> {
    checkActive();
    if (useShell()) {
      try {
        const result = await remote();
        checkActive();
        remoteActive = true;
        return result;
      } catch (error) {
        checkActive();
        if (sdk.strict || remoteActive || !(error instanceof JumbyError) ||
          !["UNAVAILABLE", "NOT_IMPLEMENTED", "UNSUPPORTED_CAPABILITY"].includes(error.code)) throw error;
        localOnly = true;
      }
    }
    return local();
  }
  const read = async (namespace: string, checkActive: CheckActive, key: string): Promise<SaveEntry | undefined> => {
    return store(checkActive, async () => {
      const result = await sdk.request("save.get", { key });
      return result.found ? { value: result.value, schemaVersion: result.schemaVersion ?? 1 } : undefined;
    }, () => readLocal(namespace)[key]);
  };
  const write = async (namespace: string, checkActive: CheckActive, key: string, value: JsonValue) => {
    checkActive();
    const safe = encodeValue(value);
    await store(checkActive, async () => {
      await sdk.request("save.set", { key, value: safe, schemaVersion: version });
    }, () => writeLocal(namespace, Object.assign(empty(), readLocal(namespace), { [key]: { value: safe, schemaVersion: version } })));
  };
  const current = async (namespace: string, checkActive: CheckActive, key: string, entry?: SaveEntry) => {
    checkActive();
    if (!entry) return undefined;
    const value = JSON.parse(JSON.stringify(entry.value)) as JsonValue;
    if (entry.schemaVersion >= version || !migrate) return value;
    const updated = await migrate(value, entry.schemaVersion, version);
    await write(namespace, checkActive, key, updated);
    return updated;
  };
  const run = async <T>(action: (namespace: string, checkActive: CheckActive) => Promise<T>) => {
    const namespace = scope();
    return serialize(namespace, (checkDeadline) => {
      const checkActive = () => {
        checkDeadline();
        if (scope() !== namespace) throw new JumbyError("SAVE_SCOPE_CHANGED", "The active save session changed.");
      };
      checkActive();
      return action(namespace, checkActive);
    });
  };
  const api = {
    async get<T = JsonValue>(key: string): Promise<T | undefined> {
      checkKey(key);
      return run(async (namespace, checkActive) =>
        (await current(namespace, checkActive, key, await read(namespace, checkActive, key))) as T | undefined);
    },
    async set(key: string, value: JsonValue): Promise<void> {
      checkKey(key);
      return run((namespace, checkActive) => write(namespace, checkActive, key, value));
    },
    async delete(key: string): Promise<void> {
      checkKey(key);
      return run((namespace, checkActive) => store(checkActive, async () => {
        await sdk.request("save.delete", { key });
      }, () => {
        const entries = Object.assign(empty(), readLocal(namespace));
        delete entries[key];
        writeLocal(namespace, entries);
      }));
    },
    async getAll(): Promise<Record<string, JsonValue>> {
      return run(async (namespace, checkActive) => {
        const entries = await store(checkActive, () => sdk.request("save.getAll", null), () => readLocal(namespace));
        const values: [string, JsonValue][] = [];
        for (const [key, entry] of Object.entries(entries)) {
          const value = await current(namespace, checkActive, key, entry);
          if (value !== undefined) values.push([key, value]);
        }
        return Object.fromEntries(values);
      });
    },
  };
  type Mutate<T> = (value: JsonValue | undefined) => { value?: JsonValue; result: T };
  const update = <T>(key: string, mutate: Mutate<T>, pending?: { start: () => boolean; skipped: T }) =>
    run(async (namespace, checkActive) => {
      if (pending && !pending.start()) return pending.skipped;
      const entry = await read(namespace, checkActive, key);
      checkActive();
      const value = entry ? JSON.parse(JSON.stringify(entry.value)) as JsonValue : undefined;
      const updated = mutate(value);
      if (updated.value !== undefined) await write(namespace, checkActive, key, updated.value);
      return updated.result;
    });
  return { api, configure, update, scope };
}
