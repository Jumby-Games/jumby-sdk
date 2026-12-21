import { isJsonValue, type JsonValue, type PlaytestLevelInfo, type PlaytestLevelsSnapshot } from "@jumby/protocol";
import { JumbyError } from "./error";
import type { RewardedOptions } from "./modules";
import type { createSave } from "./save";

export type LevelMode = "sequential" | "chapter" | "open" | "manual" | "daily";
export type LevelStatus = "locked" | "unlocked" | "completed";
export type LevelMetrics = Record<string, JsonValue>;
export type LevelMetricDirection = "higher" | "lower";

export interface LevelDefinition {
  id: string;
  name?: string;
  chapter?: string;
  requires?: readonly string[];
}

export type LevelsOptions = (
  | { mode?: "sequential"; levels?: readonly LevelDefinition[] }
  | { mode: "chapter" | "open" | "manual"; levels: readonly LevelDefinition[] }
  | { mode: "daily"; levels?: never }
) & { metrics?: Readonly<Record<string, LevelMetricDirection>> };

export type LevelRecord = {
  status: LevelStatus;
  attempts: number;
  completedAt: string | null;
  metrics?: LevelMetrics;
};

export type DailyStreak = { currentStreak: number; bestStreak: number };
export type LevelRewardedOptions = RewardedOptions;

export interface Levels {
  configure(options?: LevelsOptions): void;
  current(): Promise<string | undefined>;
  get(id: string): Promise<LevelRecord>;
  start(id: string): Promise<LevelRecord>;
  complete(id: string, metrics?: LevelMetrics): Promise<LevelRecord>;
  fail(id: string): Promise<void>;
  unlock(id: string): Promise<boolean>;
  getStreak(): Promise<DailyStreak>;
  saveCheckpoint(id: string, checkpoint: JsonValue): Promise<void>;
  getCheckpoint(id: string): Promise<JsonValue | undefined>;
  clearCheckpoint(id: string): Promise<void>;
  unlockHint(id: string, options?: LevelRewardedOptions): Promise<boolean>;
  skip(id: string, options?: LevelRewardedOptions): Promise<boolean>;
}

const key = "_jumby_levels";
const dayMs = 86_400_000;
type SavedLevel = LevelRecord & { checkpoint?: JsonValue; manualUnlock?: true };
type SavedStreak = DailyStreak & { lastDate: string };
type State = { version: 1; levels: Record<string, SavedLevel>; streak?: SavedStreak };
type Config = ReturnType<typeof configuration>;
type Track = (name: string, properties: Record<string, JsonValue>) => Promise<void>;
type ShowRewarded = (options?: RewardedOptions) => Promise<{ completed: boolean }>;

function own<T>(map: Readonly<Record<string, T>>, id: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : undefined;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function invalidConfig(message: string): never {
  throw new JumbyError("INVALID_LEVELS_CONFIG", message);
}

function configuration(options: LevelsOptions) {
  const mode = options.mode ?? "sequential";
  const manifest = options.levels;
  if (!["sequential", "chapter", "open", "manual", "daily"].includes(mode) ||
    (mode === "daily" ? manifest !== undefined : (mode !== "sequential" || manifest !== undefined) && !Array.isArray(manifest))) {
    invalidConfig("The selected levels mode does not support this manifest.");
  }
  const definitions = new Map<string, { name?: string; chapter?: string; requires: readonly string[]; previous?: readonly string[] }>();
  const ordered: string[] = [];
  const chapters = new Map<string, { ids: string[]; previous?: readonly string[] }>();
  let lastChapter: { ids: string[]; previous?: readonly string[] } | undefined;
  for (const level of manifest ?? []) {
    if (!level || !isId(level.id) || definitions.has(level.id)) {
      invalidConfig("Manifest level IDs must be unique nonempty strings.");
    }
    if (level.name !== undefined && !isId(level.name)) {
      invalidConfig("Level names must be nonempty strings.");
    }
    if (level.chapter !== undefined && !isId(level.chapter)) {
      invalidConfig("Level chapters must be nonempty strings.");
    }
    const requires = level.requires ?? [];
    if (!Array.isArray(requires) || !Array.from(requires).every(isId) || requires.includes(level.id)) {
      invalidConfig("Level prerequisites must list other manifest level IDs.");
    }
    let previous: readonly string[] | undefined;
    if (mode === "sequential" && ordered.length) previous = [ordered[ordered.length - 1]];
    if (mode === "chapter") {
      if (!isId(level.chapter)) invalidConfig("Chapter mode requires a chapter ID on every level.");
      let chapter = chapters.get(level.chapter);
      if (!chapter) {
        chapter = { ids: [], previous: lastChapter?.ids };
        chapters.set(level.chapter, chapter);
        lastChapter = chapter;
      }
      chapter.ids.push(level.id);
      previous = chapter.previous;
    }
    definitions.set(level.id, {
      ...(level.name === undefined ? {} : { name: level.name }),
      ...(level.chapter === undefined ? {} : { chapter: level.chapter }),
      requires: [...requires],
      previous,
    });
    ordered.push(level.id);
  }
  for (const { requires } of definitions.values()) {
    if (!requires.every((id) => definitions.has(id))) invalidConfig("A level prerequisite is missing from the manifest.");
  }
  if (options.metrics !== undefined && (!isMap(options.metrics) ||
    Object.values(options.metrics).some((direction) => direction !== "higher" && direction !== "lower"))) {
    invalidConfig("Metric comparison directions must be higher or lower.");
  }
  return { mode, ordered, definitions, procedural: mode === "sequential" && manifest === undefined, metrics: { ...options.metrics } };
}

function day(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time / dayMs : NaN;
}

function utcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function checkId(config: Config, id: string, today: string) {
  if (isId(id) && (config.mode === "daily" ? day(id) <= day(today)
    : config.procedural ? /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
      : config.definitions.has(id))) return;
  throw new JumbyError("UNKNOWN_LEVEL", "This level ID is not available in the configured levels mode.");
}

function invalidState(): never {
  throw new JumbyError("INVALID_LEVELS_STATE", "The saved levels state is invalid or uses an unsupported version.");
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function state(raw: JsonValue | undefined): State {
  if (raw === undefined) return { version: 1, levels: {} };
  if (!isMap(raw) || raw.version !== 1 || !isMap(raw.levels)) invalidState();
  const streak = raw.streak;
  if (streak !== undefined && (!isMap(streak) || !isId(streak.lastDate) || !Number.isFinite(day(streak.lastDate)) ||
    !count(streak.currentStreak) || !count(streak.bestStreak) || streak.bestStreak < streak.currentStreak)) invalidState();
  return raw as State;
}

function saved(value: State, id: string): SavedLevel | undefined {
  const record = own(value.levels, id);
  if (record !== undefined && (!isMap(record) || (record.status !== "unlocked" && record.status !== "completed") ||
    !count(record.attempts) || (record.status === "completed" ? typeof record.completedAt !== "string" : record.completedAt !== null) ||
    (record.metrics !== undefined && !isMap(record.metrics)) ||
    (record.manualUnlock !== undefined && record.manualUnlock !== true))) invalidState();
  return record;
}

type PlaytestOverrides = { unlockAll: boolean; unlocked: ReadonlySet<string> };

function status(
  config: Config,
  value: State,
  id: string,
  record: SavedLevel | undefined,
  overrides: PlaytestOverrides,
): LevelStatus {
  if (record?.status === "completed") return "completed";
  if (overrides.unlockAll || overrides.unlocked.has(id)) return "unlocked";
  const done = (prerequisite: string) => saved(value, prerequisite)?.status === "completed";
  if (config.procedural) return id === "1" || done(String(Number(id) - 1)) ? "unlocked" : "locked";
  const definition = config.definitions.get(id);
  if (definition && (!definition.requires.every(done) || definition.previous?.some((previous) => !done(previous)))) return "locked";
  return config.mode === "manual" && !record?.manualUnlock ? "locked" : "unlocked";
}

function getRecord(config: Config, value: State, id: string, overrides: PlaytestOverrides): LevelRecord {
  const record = saved(value, id);
  return {
    status: status(config, value, id, record, overrides),
    attempts: record?.attempts ?? 0,
    completedAt: record?.completedAt ?? null,
    ...(record?.metrics === undefined ? {} : { metrics: record.metrics }),
  };
}

function ensurePlayable(record: LevelRecord) {
  if (record.status === "locked") throw new JumbyError("LEVEL_LOCKED", "This level is locked.");
}

function withLevel(value: State, id: string, record: SavedLevel): State {
  return { ...value, levels: { ...value.levels, [id]: record } };
}

function metricInput(config: Config, metrics: LevelMetrics): LevelMetrics {
  if (!isMap(metrics) || !isJsonValue(metrics) || Object.entries(metrics).some(([name, value]) =>
    own(config.metrics, name) !== undefined && typeof value !== "number")) {
    throw new JumbyError("INVALID_LEVEL_METRICS", "Metrics must be JSON-compatible; compared metrics must be finite numbers.");
  }
  return JSON.parse(JSON.stringify(metrics)) as LevelMetrics;
}

function bestMetrics(config: Config, existing: LevelMetrics | undefined, metrics: LevelMetrics): LevelMetrics {
  const updates = Object.entries(metrics).filter(([name, value]) => {
    const direction = own(config.metrics, name);
    const prior = existing && own(existing, name);
    return direction === undefined || typeof prior !== "number" ||
      (typeof value === "number" && (direction === "higher" ? value > prior : value < prior));
  });
  return { ...existing, ...Object.fromEntries(updates) };
}

function recordStreak(value: State, date: string): State {
  const prior = value.streak;
  const gap = prior ? day(date) - day(prior.lastDate) : Infinity;
  if (gap <= 0) return value;
  const currentStreak = gap === 1 && prior ? prior.currentStreak + 1 : 1;
  return {
    ...value,
    streak: { lastDate: date, currentStreak, bestStreak: Math.max(currentStreak, prior?.bestStreak ?? 0) },
  };
}

export function createLevels(
  save: ReturnType<typeof createSave>,
  track: Track,
  showRewarded: ShowRewarded,
  onStateChange?: () => void,
) {
  let config = configuration({});
  let configured = false;
  let touched = false;
  let activeLevelId: string | null = null;
  const overrides = { unlockAll: false, unlocked: new Set<string>() };
  const checkpoints = new Map<string, {
    active: Config;
    value: JsonValue;
    result: Promise<void>;
    cancel: () => void;
  }>();
  const checkpointKey = (id: string) => JSON.stringify([save.scope(), id]);
  const cancelCheckpoint = (id: string) => checkpoints.get(checkpointKey(id))?.cancel();
  const update = <T>(action: (value: State) => { value?: State; result: T }) => save.update(key, (raw) => action(state(raw)));
  const read = <T>(action: (value: State) => T) => update((value) => ({ result: action(value) }));
  const context = (id: string) => {
    const active = config;
    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    checkId(active, id, today);
    return { active, now, today };
  };
  const emit = (name: string, active: Config, id: string, record: LevelRecord) => {
    void track(name, { level: id, mode: active.mode, attempts: record.attempts }).catch(() => {});
  };
  const notify = () => {
    onStateChange?.();
  };
  const findCurrent = (active: Config, value: State, today: string): string | undefined => {
    if (active.mode === "daily") return today;
    if (active.procedural) {
      let number = 1;
      while (Number.isSafeInteger(number) && saved(value, String(number))?.status === "completed") number++;
      return Number.isSafeInteger(number) ? String(number) : undefined;
    }
    return active.ordered.find((id) => status(active, value, id, saved(value, id), overrides) === "unlocked");
  };

  async function finish(id: string, metrics?: LevelMetrics, rewarded = false) {
    touched = true;
    const { active, now, today } = context(id);
    const input = metrics === undefined ? undefined : metricInput(active, metrics);
    cancelCheckpoint(id);
    const record = await update((value) => {
      const before = getRecord(active, value, id, overrides);
      ensurePlayable(before);
      if (rewarded && before.status === "completed") return { result: undefined };
      const after: LevelRecord = {
        ...before,
        status: "completed",
        completedAt: before.completedAt ?? now,
        ...(input === undefined ? {} : { metrics: bestMetrics(active, before.metrics, input) }),
      };
      let next = withLevel(value, id, after);
      if (active.mode === "daily" && id === today && before.status !== "completed") next = recordStreak(next, today);
      return { value: next, result: after };
    });
    if (record) {
      emit(rewarded ? "level_skip" : "level_complete", active, id, record);
      notify();
    }
    return record;
  }

  async function reward(id: string, options: RewardedOptions | undefined, skip: boolean) {
    touched = true;
    const { active } = context(id);
    const record = await read((value) => getRecord(active, value, id, overrides));
    ensurePlayable(record);
    if (skip && record.status === "completed") return false;
    if (config !== active || !(await showRewarded(options)).completed || config !== active) return false;
    if (skip) return (await finish(id, undefined, true)) !== undefined;
    emit("level_hint_unlocked", active, id, record);
    return true;
  }

  function proceduralIds(value: State, currentId: string | undefined): string[] {
    const known = new Set<number>([1]);
    const collect = (id: string | null | undefined) => {
      if (id && /^[1-9]\d*$/.test(id)) {
        const n = Number(id);
        if (Number.isSafeInteger(n)) known.add(n);
      }
    };
    collect(currentId);
    collect(activeLevelId);
    for (const id of Object.keys(value.levels)) collect(id);
    for (const id of overrides.unlocked) collect(id);
    let max = 1;
    for (const n of known) if (n > max) max = n;
    const ids: number[] = [];
    const rangeEnd = Math.min(max, 200);
    for (let i = 1; i <= rangeEnd; i++) ids.push(i);
    if (max > 200) {
      for (const n of Array.from(known).sort((a, b) => a - b)) {
        if (n > 200) ids.push(n);
      }
    }
    return ids.map(String);
  }

  function dailyIds(value: State, today: string): string[] {
    const ids = new Set<string>([today]);
    for (const id of Object.keys(value.levels)) {
      if (Number.isFinite(day(id)) && day(id) <= day(today)) ids.add(id);
    }
    if (activeLevelId && Number.isFinite(day(activeLevelId)) && day(activeLevelId) <= day(today)) {
      ids.add(activeLevelId);
    }
    return Array.from(ids).sort().reverse();
  }

  const api: Levels = {
    configure(options = {}) {
      config = configuration(options);
      configured = true;
      activeLevelId = null;
      notify();
    },
    async current() {
      touched = true;
      const active = config;
      const today = utcDate();
      return read((value) => findCurrent(active, value, today));
    },
    async get(id) {
      touched = true;
      const { active } = context(id);
      return read((value) => getRecord(active, value, id, overrides));
    },
    async start(id) {
      touched = true;
      const { active } = context(id);
      const record = await update((value) => {
        const before = getRecord(active, value, id, overrides);
        ensurePlayable(before);
        const attempts = before.attempts + 1;
        if (!count(attempts)) invalidState();
        const after = { ...before, attempts };
        return { value: withLevel(value, id, { ...saved(value, id), ...after }), result: after };
      });
      activeLevelId = id;
      emit("level_start", active, id, record);
      notify();
      return record;
    },
    async complete(id, metrics) {
      return (await finish(id, metrics))!;
    },
    async fail(id) {
      touched = true;
      const { active } = context(id);
      const record = await read((value) => getRecord(active, value, id, overrides));
      ensurePlayable(record);
      emit("level_fail", active, id, record);
    },
    async unlock(id) {
      touched = true;
      const { active } = context(id);
      if (active.mode !== "manual") throw new JumbyError("INVALID_LEVEL_MODE", "Explicit unlocks require manual mode.");
      const record = await update((value) => {
        const before = getRecord(active, value, id, overrides);
        if (before.status !== "locked") return { result: undefined };
        const { requires } = active.definitions.get(id)!;
        if (!requires.every((required) => saved(value, required)?.status === "completed")) return { result: undefined };
        const after: LevelRecord = { ...before, status: "unlocked" };
        return { value: withLevel(value, id, { ...saved(value, id), ...after, manualUnlock: true }), result: after };
      });
      if (record) {
        emit("level_unlock", active, id, record);
        notify();
      }
      return record !== undefined;
    },
    async getStreak() {
      touched = true;
      if (config.mode !== "daily") throw new JumbyError("INVALID_LEVEL_MODE", "Streaks require daily mode.");
      const today = day(utcDate());
      return read(({ streak }) => {
        if (!streak) return { currentStreak: 0, bestStreak: 0 };
        const gap = today - day(streak.lastDate);
        return { currentStreak: gap >= 0 && gap <= 1 ? streak.currentStreak : 0, bestStreak: streak.bestStreak };
      });
    },
    async saveCheckpoint(id, checkpoint) {
      if (!isJsonValue(checkpoint)) throw new JumbyError("INVALID_LEVEL_CHECKPOINT", "A checkpoint must be JSON-compatible.");
      const snapshot = JSON.parse(JSON.stringify(checkpoint)) as JsonValue;
      touched = true;
      const { active } = context(id);
      const batchKey = checkpointKey(id);
      const queued = checkpoints.get(batchKey);
      if (queued) {
        queued.active = active;
        queued.value = snapshot;
        return queued.result;
      }

      const remove = () => {
        if (checkpoints.get(batchKey) !== batch) return false;
        checkpoints.delete(batchKey);
        return true;
      };
      let cancel!: () => void;
      const skipped = new Promise<void>((resolve) => { cancel = () => { remove(); resolve(); }; });
      const write: Promise<void> = save.update(key, (raw) => {
        const value = state(raw);
        const record = getRecord(batch.active, value, id, overrides);
        ensurePlayable(record);
        return { value: withLevel(value, id, { ...saved(value, id), ...record, checkpoint: batch.value }), result: undefined };
      }, { start: remove, skipped: undefined });
      const batch = { active, value: snapshot, cancel, result: Promise.race([write, skipped]).finally(remove) };
      checkpoints.set(batchKey, batch);
      return batch.result;
    },
    async getCheckpoint(id) {
      touched = true;
      context(id);
      return read((value) => saved(value, id)?.checkpoint);
    },
    async clearCheckpoint(id) {
      touched = true;
      context(id);
      cancelCheckpoint(id);
      await update((value) => {
        const record = saved(value, id);
        if (record?.checkpoint === undefined) return { result: undefined };
        const next = { ...record };
        delete next.checkpoint;
        return { value: withLevel(value, id, next), result: undefined };
      });
    },
    async unlockHint(id, options) {
      return reward(id, options, false);
    },
    async skip(id, options) {
      return reward(id, options, true);
    },
  };

  const playtest = {
    isActive(): boolean {
      return configured || touched;
    },
    async snapshot(canJump: boolean): Promise<PlaytestLevelsSnapshot> {
      const active = config;
      const today = utcDate();
      return read((value) => {
        const currentId = findCurrent(active, value, today);
        const ids = active.mode === "daily"
          ? dailyIds(value, today)
          : active.procedural
            ? proceduralIds(value, currentId)
            : active.ordered;
        const levels: PlaytestLevelInfo[] = ids.map((id) => {
          const def = active.definitions.get(id);
          const rec = getRecord(active, value, id, overrides);
          return {
            id,
            ...(def?.name === undefined ? {} : { name: def.name }),
            ...(def?.chapter === undefined ? {} : { chapter: def.chapter }),
            status: rec.status,
            attempts: rec.attempts,
          };
        });
        return {
          mode: active.mode,
          procedural: active.procedural,
          currentLevelId: currentId ?? null,
          activeLevelId,
          levels,
          canJump,
        };
      });
    },
    prepareJump(levelId: string): void {
      context(levelId);
      touched = true;
      overrides.unlocked.add(levelId);
      activeLevelId = levelId;
    },
    unlockAll(): void {
      overrides.unlockAll = true;
    },
    reset(): void {
      overrides.unlockAll = false;
      overrides.unlocked.clear();
      activeLevelId = null;
    },
  };

  return { api, playtest };
}
