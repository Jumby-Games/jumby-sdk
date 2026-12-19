export const BRIDGE_CHANNEL = "jumby" as const;
export const PROTOCOL_VERSION = 1 as const;
export const SDK_MAJOR_VERSION = 1 as const;
export const PLAYTEST_CAPABILITY = "playtest" as const;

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
  readonly profile?: PlayerProfile;
  readonly locale?: string;
}

export interface PlayerProfile {
  readonly playerId: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface SaveEntry {
  readonly value: JsonValue;
  readonly schemaVersion: number;
}

export interface LeaderboardEntry {
  readonly rank: number;
  readonly score: number;
  readonly player: PlayerProfile;
}

export interface LeaderboardQuery {
  leaderboardId: string;
  periodKey?: string;
}

export type MultiplayerState = Record<string, JsonValue>;

export interface MultiplayerMatchOptions {
  maxPlayers?: number;
  metadata?: MultiplayerState;
}

export interface MultiplayerCreateRoomOptions extends MultiplayerMatchOptions {
  isPublic?: boolean;
}

export interface MultiplayerRoomTicket {
  roomId: string;
  code: string;
  wsUrl: string;
  token: string;
  shareUrl: string;
  playerId: string;
}

export interface MultiplayerRoomListing {
  id: string;
  code: string;
  playerCount: number;
  maxPlayers: number;
  metadata: MultiplayerState;
}

export interface MultiplayerPlayer {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly isHost: boolean;
  readonly state: Readonly<MultiplayerState>;
}

export type MultiplayerClientFrame =
  | { type: "send"; event: string; payload: JsonValue; targetId?: string }
  | { type: "set_state"; patch: MultiplayerState }
  | { type: "set_player_state"; patch: MultiplayerState }
  | { type: "lock" }
  | { type: "ping" };

export type MultiplayerServerFrame =
  | { type: "welcome"; roomId: string; code: string; selfId: string; hostId: string; players: MultiplayerPlayer[]; state: MultiplayerState }
  | { type: "message"; event: string; payload: JsonValue; fromId: string }
  | { type: "state_changed"; state: MultiplayerState; patch: MultiplayerState }
  | { type: "players_changed"; players: MultiplayerPlayer[] }
  | { type: "host_changed"; hostId: string }
  | ({ type: "error" } & BridgeError)
  | { type: "pong" };

export type PlaytestLevelMode = "sequential" | "chapter" | "open" | "manual" | "daily";
export type PlaytestLevelStatus = "locked" | "unlocked" | "completed";
export type PlaytestResetScope = "all" | "levels" | "economy";

export interface PlaytestLevelInfo {
  readonly id: string;
  readonly name?: string;
  readonly chapter?: string;
  readonly status: PlaytestLevelStatus;
  readonly attempts: number;
}

export interface PlaytestLevelsSnapshot {
  readonly mode: PlaytestLevelMode;
  readonly procedural: boolean;
  readonly currentLevelId: string | null;
  readonly activeLevelId: string | null;
  readonly levels: readonly PlaytestLevelInfo[];
  readonly canJump: boolean;
}

export interface PlaytestEconomySnapshot {
  readonly currencies: Readonly<Record<string, number>>;
  readonly items: Readonly<Record<string, number>>;
  readonly upgrades: Readonly<Record<string, number>>;
}

export interface PlaytestState {
  readonly levels?: PlaytestLevelsSnapshot;
  readonly economy?: PlaytestEconomySnapshot;
}

export type PlaytestCommand =
  | { type: "playtest.getState" }
  | { type: "playtest.jumpToLevel"; levelId: string }
  | { type: "playtest.unlockAll" }
  | { type: "playtest.resetProgress"; scope?: PlaytestResetScope }
  | { type: "playtest.grantCurrency"; currency: string; amount: number };

export type PlaytestCommandType = PlaytestCommand["type"];

type GameSignal =
  | "game.loadingStart"
  | "game.loadingFinished"
  | "game.ready"
  | "game.start"
  | "game.pause"
  | "game.resume"
  | "game.over"
  | "game.restart";

export type GameLifecycleEvent =
  | { [Type in GameSignal]: { type: Type } }[GameSignal]
  | { type: "game.loadingProgress"; progress: number }
  | { type: "game.error"; error: BridgeError };

export type ShellLifecycleEvent = Extract<GameLifecycleEvent, { type: "game.pause" | "game.resume" | "game.error" }>;
export type ShellControlEvent = ShellLifecycleEvent | { type: "game.audioMute"; muted: boolean };

export interface BridgeOperations {
  "analytics.track": {
    params: { name: string; properties?: Record<string, JsonValue> };
    result: null;
  };
  "ads.showRewarded": {
    params: null | { placement?: string };
    result: { completed: boolean };
  };
  "ads.showCommercial": {
    params: null;
    result: { completed: boolean };
  };
  "save.get": {
    params: { key: string };
    result: { found: false } | { found: true; value: JsonValue; schemaVersion?: number };
  };
  "save.set": {
    params: { key: string; value: JsonValue; schemaVersion?: number };
    result: null;
  };
  "save.delete": { params: { key: string }; result: null };
  "save.getAll": { params: null; result: Record<string, SaveEntry> };
  "player.login": { params: null; result: { signedIn: boolean } };
  "player.getProfile": { params: null; result: PlayerProfile | null };
  "share.createUrl": { params: { params: Record<string, string> }; result: { url: string } };
  "share.getParam": { params: { name: string }; result: { value: string | null } };
  "leaderboards.submitScore": { params: LeaderboardQuery & { score: number }; result: null };
  "leaderboards.getTopScores": { params: LeaderboardQuery & { limit?: number }; result: LeaderboardEntry[] };
  "leaderboards.getPlayerRank": { params: LeaderboardQuery; result: LeaderboardEntry | null };
  "multiplayer.createRoom": { params: MultiplayerCreateRoomOptions; result: MultiplayerRoomTicket };
  "multiplayer.joinRoom": { params: { codeOrRoomId: string }; result: MultiplayerRoomTicket };
  "multiplayer.quickMatch": { params: MultiplayerMatchOptions; result: MultiplayerRoomTicket };
  "multiplayer.listRooms": { params: null; result: { rooms: MultiplayerRoomListing[] } };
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

export type PlaytestStateMessage = BridgeEnvelope & {
  type: "sdk.playtest.state";
  sessionId: string;
  state: PlaytestState;
};

export type PlaytestCommandResultMessage = BridgeEnvelope & {
  type: "sdk.playtest.result";
  commandId: string;
  sessionId: string;
  command: PlaytestCommandType;
} & ({ ok: true; state?: PlaytestState } | { ok: false; error: BridgeError });

export type PlaytestCommandMessage = BridgeEnvelope & {
  type: "shell.playtest";
  commandId: string;
  sessionId: string;
  command: PlaytestCommand;
};

export type GameToShellMessage =
  | InitializeMessage
  | (BridgeEnvelope & { type: "sdk.lifecycle"; sessionId: string; event: GameLifecycleEvent })
  | BridgeRequest
  | PlaytestStateMessage
  | PlaytestCommandResultMessage;

export type ShellToGameMessage =
  | InitializeResult
  | (BridgeEnvelope & { type: "shell.lifecycle"; sessionId: string; event: ShellControlEvent })
  | (BridgeEnvelope & {
    type: "shell.request.progress";
    requestId: string;
    sessionId: string;
    method: "ads.showCommercial" | "ads.showRewarded";
    stage: "started";
  })
  | BridgeResponse
  | PlaytestCommandMessage;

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
    (value.profile === undefined || isPlayerProfile(value.profile)) &&
    (value.player === undefined || (isRecord(value.player) && isNonemptyString(value.player.id) &&
      (value.player.displayName === undefined || isNonemptyString(value.player.displayName))));
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isPlayerProfile(value: unknown): value is PlayerProfile {
  return isRecord(value) && isNonemptyString(value.playerId) && typeof value.displayName === "string" &&
    (value.avatarUrl === null || isHttpUrl(value.avatarUrl));
}

function isUnitInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function isGameLifecycleEvent(value: unknown): value is GameLifecycleEvent {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "game.loadingStart":
    case "game.loadingFinished":
    case "game.ready":
    case "game.start":
    case "game.pause":
    case "game.resume":
    case "game.over":
    case "game.restart":
      return true;
    case "game.loadingProgress":
      return isUnitInterval(value.progress);
    case "game.error":
      return isBridgeError(value.error);
    default:
      return false;
  }
}

function isShellControlEvent(value: unknown): value is ShellControlEvent {
  return isRecord(value) && (value.type === "game.pause" || value.type === "game.resume" ||
    (value.type === "game.error" && isBridgeError(value.error)) ||
    (value.type === "game.audioMute" && typeof value.muted === "boolean"));
}

function isDenseArray(value: unknown, isItem: (item: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === value.length &&
    keys.every((key, index) => key === String(index) && isItem(value[index]));
}

export function isJsonValue(value: unknown): value is JsonValue {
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

const methods = {
  "analytics.track": true, "ads.showRewarded": true, "ads.showCommercial": true,
  "save.get": true, "save.set": true, "save.delete": true, "save.getAll": true,
  "player.login": true, "player.getProfile": true, "share.createUrl": true, "share.getParam": true,
  "leaderboards.submitScore": true, "leaderboards.getTopScores": true, "leaderboards.getPlayerRank": true,
  "multiplayer.createRoom": true, "multiplayer.joinRoom": true, "multiplayer.quickMatch": true, "multiplayer.listRooms": true,
} satisfies Record<BridgeMethod, true>;

function isBridgeMethod(value: unknown): value is BridgeMethod {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(methods, value);
}

export const IDENTIFIER_PATTERN = /^[a-zA-Z0-9_.-]{1,80}$/;
export const MAX_ANALYTICS_PROPERTIES_CHARS = 8_192;
export const MAX_SCHEMA_VERSION = 2_147_483_647;
export const MAX_COMPRESSED_SAVE_BYTES = 1_000_000;
export const MAX_LEADERBOARD_LIMIT = 100;
export const MAX_LEADERBOARD_SCORE = 1e12;

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

export function isAnalyticsProperties(value: unknown): value is Record<string, JsonValue> {
  if (!isRecord(value) || !isJsonValue(value)) return false;
  try {
    return JSON.stringify(value).length <= MAX_ANALYTICS_PROPERTIES_CHARS;
  } catch {
    return false;
  }
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isSchemaVersion(value: unknown): value is number {
  return isPositiveSafeInteger(value) && value <= MAX_SCHEMA_VERSION;
}

export function isLeaderboardLimit(value: unknown): value is number {
  return isPositiveSafeInteger(value) && value <= MAX_LEADERBOARD_LIMIT;
}

export function isLeaderboardScore(value: unknown): value is number {
  return isFiniteNumber(value) && Math.abs(value) <= MAX_LEADERBOARD_SCORE;
}

export function resolveLeaderboardPeriod(input = "all", now = new Date()): string | undefined {
  if (input === "all") return "all";
  if (input === "daily") return `daily:${now.toISOString().slice(0, 10)}`;
  if (input === "weekly") {
    const monday = new Date(now);
    monday.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
    return `weekly:${monday.toISOString().slice(0, 10)}`;
  }
  const match = /^(daily|weekly):(\d{4}-\d{2}-\d{2})$/.exec(input);
  if (!match?.[2]) return undefined;
  const date = new Date(`${match[2]}T00:00:00Z`);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== match[2]) return undefined;
  if (match[1] === "weekly" && date.getUTCDay() !== 1) return undefined;
  return input;
}

export function isLeaderboardPeriodKey(value: unknown): value is string {
  return typeof value === "string" && resolveLeaderboardPeriod(value) !== undefined;
}

export function isSaveEntries(value: unknown): value is Record<string, SaveEntry> {
  return isRecord(value) && Object.entries(value).every(([key, entry]) => isNonemptyString(key) &&
    isRecord(entry) && isSchemaVersion(entry.schemaVersion) && isJsonValue(entry.value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isLeaderboardEntry(value: unknown): value is LeaderboardEntry {
  return isRecord(value) && isPositiveSafeInteger(value.rank) && isFiniteNumber(value.score) && isPlayerProfile(value.player);
}

function isLeaderboardQuery(value: unknown): value is Record<string, unknown> & LeaderboardQuery {
  return isRecord(value) && isIdentifier(value.leaderboardId) &&
    (value.periodKey === undefined || isLeaderboardPeriodKey(value.periodKey));
}

function isMultiplayerState(value: unknown): value is MultiplayerState {
  return isRecord(value) && isJsonValue(value);
}

function isMaxPlayers(value: unknown): value is number {
  return isPositiveSafeInteger(value) && value <= 16;
}

export function isMultiplayerMatchOptions(value: unknown): value is MultiplayerMatchOptions {
  return isRecord(value) && (value.maxPlayers === undefined || isMaxPlayers(value.maxPlayers)) &&
    (value.metadata === undefined || isMultiplayerState(value.metadata));
}

export function isMultiplayerCreateRoomOptions(value: unknown): value is MultiplayerCreateRoomOptions {
  return isRecord(value) && isMultiplayerMatchOptions(value) &&
    (value.isPublic === undefined || typeof value.isPublic === "boolean");
}

function isWebSocketUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (url.protocol === "wss:" || url.protocol === "ws:") && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

export function isMultiplayerRoomTicket(value: unknown): value is MultiplayerRoomTicket {
  return isRecord(value) && isNonemptyString(value.roomId) && isNonemptyString(value.code) &&
    isWebSocketUrl(value.wsUrl) && isNonemptyString(value.token) && isHttpUrl(value.shareUrl) &&
    isNonemptyString(value.playerId);
}

function isMultiplayerRoomListing(value: unknown): value is MultiplayerRoomListing {
  return isRecord(value) && isNonemptyString(value.id) && isNonemptyString(value.code) &&
    isMaxPlayers(value.maxPlayers) && typeof value.playerCount === "number" &&
    Number.isSafeInteger(value.playerCount) && value.playerCount >= 0 && value.playerCount <= value.maxPlayers &&
    isMultiplayerState(value.metadata);
}

function isMultiplayerPlayer(value: unknown): value is MultiplayerPlayer {
  return isRecord(value) && isNonemptyString(value.id) && typeof value.displayName === "string" &&
    (value.avatarUrl === null || isHttpUrl(value.avatarUrl)) && typeof value.isHost === "boolean" &&
    isMultiplayerState(value.state);
}

export function isMultiplayerClientFrame(value: unknown): value is MultiplayerClientFrame {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "send":
      return isNonemptyString(value.event) && isJsonValue(value.payload) &&
        (value.targetId === undefined || isNonemptyString(value.targetId));
    case "set_state":
    case "set_player_state":
      return isMultiplayerState(value.patch);
    case "lock":
    case "ping":
      return true;
    default:
      return false;
  }
}

export function isMultiplayerServerFrame(value: unknown): value is MultiplayerServerFrame {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case "welcome":
      return isNonemptyString(value.roomId) && isNonemptyString(value.code) && isNonemptyString(value.selfId) &&
        isNonemptyString(value.hostId) && isDenseArray(value.players, isMultiplayerPlayer) && isMultiplayerState(value.state);
    case "message":
      return isNonemptyString(value.event) && isJsonValue(value.payload) && isNonemptyString(value.fromId);
    case "state_changed":
      return isMultiplayerState(value.state) && isMultiplayerState(value.patch);
    case "players_changed":
      return isDenseArray(value.players, isMultiplayerPlayer);
    case "host_changed":
      return isNonemptyString(value.hostId);
    case "error":
      return isBridgeError(value);
    case "pong":
      return true;
    default:
      return false;
  }
}

function isRequestParams(method: BridgeMethod, value: unknown): boolean {
  switch (method) {
    case "analytics.track":
      return isRecord(value) && isIdentifier(value.name) &&
        (value.properties === undefined || isAnalyticsProperties(value.properties));
    case "ads.showRewarded":
      return value === null || (isRecord(value) && (value.placement === undefined || isNonemptyString(value.placement)));
    case "ads.showCommercial":
    case "save.getAll":
    case "player.login":
    case "player.getProfile":
    case "multiplayer.listRooms":
      return value === null;
    case "save.get":
    case "save.delete":
      return isRecord(value) && isIdentifier(value.key);
    case "save.set":
      return isRecord(value) && isIdentifier(value.key) && isJsonValue(value.value) &&
        (value.schemaVersion === undefined || isSchemaVersion(value.schemaVersion));
    case "share.createUrl":
      return isRecord(value) && isRecord(value.params) && Object.values(value.params).every((entry) => typeof entry === "string");
    case "share.getParam":
      return isRecord(value) && isNonemptyString(value.name);
    case "leaderboards.submitScore":
      return isLeaderboardQuery(value) && isLeaderboardScore(value.score);
    case "leaderboards.getTopScores":
      return isLeaderboardQuery(value) && (value.limit === undefined || isLeaderboardLimit(value.limit));
    case "leaderboards.getPlayerRank":
      return isLeaderboardQuery(value);
    case "multiplayer.createRoom":
      return isMultiplayerCreateRoomOptions(value);
    case "multiplayer.joinRoom":
      return isRecord(value) && isNonemptyString(value.codeOrRoomId);
    case "multiplayer.quickMatch":
      return isMultiplayerMatchOptions(value);
  }
}

function isResponseResult(method: BridgeMethod, value: unknown): boolean {
  switch (method) {
    case "analytics.track":
    case "save.set":
    case "save.delete":
    case "leaderboards.submitScore":
      return value === null;
    case "ads.showRewarded":
    case "ads.showCommercial":
      return isRecord(value) && typeof value.completed === "boolean";
    case "save.get":
      return isRecord(value) && (value.found === false || (value.found === true && isJsonValue(value.value) &&
        (value.schemaVersion === undefined || isSchemaVersion(value.schemaVersion))));
    case "save.getAll":
      return isSaveEntries(value);
    case "player.login":
      return isRecord(value) && typeof value.signedIn === "boolean";
    case "player.getProfile":
      return value === null || isPlayerProfile(value);
    case "share.createUrl":
      return isRecord(value) && isHttpUrl(value.url);
    case "share.getParam":
      return isRecord(value) && (value.value === null || typeof value.value === "string");
    case "leaderboards.getTopScores":
      return isDenseArray(value, isLeaderboardEntry);
    case "leaderboards.getPlayerRank":
      return value === null || isLeaderboardEntry(value);
    case "multiplayer.createRoom":
    case "multiplayer.joinRoom":
    case "multiplayer.quickMatch":
      return isMultiplayerRoomTicket(value);
    case "multiplayer.listRooms":
      return isRecord(value) && isDenseArray(value.rooms, isMultiplayerRoomListing);
  }
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCountMap(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.entries(value).every(([key, count]) => isNonemptyString(key) && isNonnegativeSafeInteger(count));
}

function isPlaytestLevelInfo(value: unknown): value is PlaytestLevelInfo {
  return isRecord(value) && isNonemptyString(value.id) &&
    (value.name === undefined || isNonemptyString(value.name)) &&
    (value.chapter === undefined || isNonemptyString(value.chapter)) &&
    (value.status === "locked" || value.status === "unlocked" || value.status === "completed") &&
    isNonnegativeSafeInteger(value.attempts);
}

function isPlaytestLevelsSnapshot(value: unknown): value is PlaytestLevelsSnapshot {
  return isRecord(value) &&
    (value.mode === "sequential" || value.mode === "chapter" || value.mode === "open" || value.mode === "manual" || value.mode === "daily") &&
    typeof value.procedural === "boolean" &&
    (value.currentLevelId === null || isNonemptyString(value.currentLevelId)) &&
    (value.activeLevelId === null || isNonemptyString(value.activeLevelId)) &&
    isDenseArray(value.levels, isPlaytestLevelInfo) &&
    typeof value.canJump === "boolean";
}

function isPlaytestEconomySnapshot(value: unknown): value is PlaytestEconomySnapshot {
  return isRecord(value) && isCountMap(value.currencies) && isCountMap(value.items) && isCountMap(value.upgrades);
}

export function isPlaytestState(value: unknown): value is PlaytestState {
  return isRecord(value) &&
    (value.levels === undefined || isPlaytestLevelsSnapshot(value.levels)) &&
    (value.economy === undefined || isPlaytestEconomySnapshot(value.economy));
}

const playtestCommands = {
  "playtest.getState": true,
  "playtest.jumpToLevel": true,
  "playtest.unlockAll": true,
  "playtest.resetProgress": true,
  "playtest.grantCurrency": true,
} satisfies Record<PlaytestCommandType, true>;

function isPlaytestCommandType(value: unknown): value is PlaytestCommandType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(playtestCommands, value);
}

export function isPlaytestCommand(value: unknown): value is PlaytestCommand {
  if (!isRecord(value) || !isPlaytestCommandType(value.type)) return false;
  switch (value.type) {
    case "playtest.getState":
    case "playtest.unlockAll":
      return true;
    case "playtest.jumpToLevel":
      return isNonemptyString(value.levelId);
    case "playtest.resetProgress":
      return value.scope === undefined || value.scope === "all" || value.scope === "levels" || value.scope === "economy";
    case "playtest.grantCurrency":
      return isNonemptyString(value.currency) && isPositiveSafeInteger(value.amount);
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
    case "sdk.playtest.state":
      return isNonemptyString(value.sessionId) && isPlaytestState(value.state);
    case "sdk.playtest.result":
      return isNonemptyString(value.commandId) && isNonemptyString(value.sessionId) &&
        isPlaytestCommandType(value.command) &&
        ((value.ok === true && (value.state === undefined || isPlaytestState(value.state))) ||
          (value.ok === false && isBridgeError(value.error)));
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
      return isNonemptyString(value.sessionId) && isShellControlEvent(value.event);
    case "shell.request.progress":
      return isNonemptyString(value.sessionId) && isNonemptyString(value.requestId) && value.stage === "started" &&
        (value.method === "ads.showCommercial" || value.method === "ads.showRewarded");
    case "shell.response":
      return isNonemptyString(value.requestId) && isNonemptyString(value.sessionId) &&
        isBridgeMethod(value.method) && ((value.ok === true && isResponseResult(value.method, value.result)) ||
        (value.ok === false && isBridgeError(value.error)));
    case "shell.playtest":
      return isNonemptyString(value.commandId) && isNonemptyString(value.sessionId) && isPlaytestCommand(value.command);
    default:
      return false;
  }
}
