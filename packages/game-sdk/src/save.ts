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
const queues = new Map<string, Promise<unknown>>();
const memoryOnly = new Set<string>();
const empty = (): Record<string, SaveEntry> => Object.create(null);

function serialize<T>(key: string, action: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(action);
  const done = next.catch(() => {});
  queues.set(key, done);
  void done.then(() => {
    if (queues.get(key) === done) queues.delete(key);
  });
  return next;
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
  async function store<T>(remote: () => Promise<T>, local: () => T): Promise<T> {
    if (useShell()) {
      try {
        const result = await remote();
        remoteActive = true;
        return result;
      } catch (error) {
        if (sdk.strict || remoteActive || !(error instanceof JumbyError) ||
          !["UNAVAILABLE", "NOT_IMPLEMENTED", "UNSUPPORTED_CAPABILITY"].includes(error.code)) throw error;
        localOnly = true;
      }
    }
    return local();
  }
  const read = async (namespace: string, key: string): Promise<SaveEntry | undefined> => {
    return store(async () => {
      const result = await sdk.request("save.get", { key });
      return result.found ? { value: result.value, schemaVersion: result.schemaVersion ?? 1 } : undefined;
    }, () => readLocal(namespace)[key]);
  };
  const write = async (namespace: string, key: string, value: JsonValue) => {
    if (scope() !== namespace) throw new JumbyError("SAVE_SCOPE_CHANGED", "The active save session changed.");
    const safe = encodeValue(value);
    await store(async () => {
      await sdk.request("save.set", { key, value: safe, schemaVersion: version });
    }, () => writeLocal(namespace, Object.assign(empty(), readLocal(namespace), { [key]: { value: safe, schemaVersion: version } })));
  };
  const current = async (namespace: string, key: string, entry?: SaveEntry) => {
    if (!entry) return undefined;
    const value = JSON.parse(JSON.stringify(entry.value)) as JsonValue;
    if (entry.schemaVersion >= version || !migrate) return value;
    const updated = await migrate(value, entry.schemaVersion, version);
    await write(namespace, key, updated);
    return updated;
  };
  const run = async <T>(action: (namespace: string) => Promise<T>) => {
    const namespace = scope();
    return serialize(namespace, () => {
      if (scope() !== namespace) throw new JumbyError("SAVE_SCOPE_CHANGED", "The active save session changed.");
      return action(namespace);
    });
  };
  const api = {
    async get<T = JsonValue>(key: string): Promise<T | undefined> {
      checkKey(key);
      return run(async (namespace) => (await current(namespace, key, await read(namespace, key))) as T | undefined);
    },
    async set(key: string, value: JsonValue): Promise<void> {
      checkKey(key);
      return run((namespace) => write(namespace, key, value));
    },
    async delete(key: string): Promise<void> {
      checkKey(key);
      return run((namespace) => store(async () => {
        await sdk.request("save.delete", { key });
      }, () => {
        const entries = Object.assign(empty(), readLocal(namespace));
        delete entries[key];
        writeLocal(namespace, entries);
      }));
    },
    async getAll(): Promise<Record<string, JsonValue>> {
      return run(async (namespace) => {
        const entries = await store(() => sdk.request("save.getAll", null), () => readLocal(namespace));
        const values: [string, JsonValue][] = [];
        for (const [key, entry] of Object.entries(entries)) {
          const value = await current(namespace, key, entry);
          if (value !== undefined) values.push([key, value]);
        }
        return Object.fromEntries(values);
      });
    },
  };
  const update = <T>(key: string, mutate: (value: JsonValue | undefined) => { value?: JsonValue; result: T }) =>
    run(async (namespace) => {
      const entry = await read(namespace, key);
      const value = entry ? JSON.parse(JSON.stringify(entry.value)) as JsonValue : undefined;
      const updated = mutate(value);
      if (updated.value !== undefined) await write(namespace, key, updated.value);
      return updated.result;
    });
  return { api, configure, update };
}
