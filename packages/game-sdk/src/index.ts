import {
  BRIDGE_CHANNEL,
  PLAYTEST_CAPABILITY,
  PROTOCOL_VERSION,
  isGameToShellMessage,
  isShellToGameMessage,
  type BridgeError,
  type BridgeMethod,
  type BridgeOperations,
  type BridgeResponse,
  type GameLifecycleEvent,
  type InitializeResult,
  type SessionContext,
  type ShellControlEvent,
} from "@jumby/protocol";
import { version } from "../package.json";
import { JumbyError, type JumbyDiagnostic } from "./error";
import { Lifecycle, lockFrameScroll } from "./lifecycle";
import { createModules } from "./modules";
import type { SaveOptions } from "./save";

export { PLAYTEST_CAPABILITY } from "@jumby/protocol";
export type {
  GameLifecycleEvent, PlaytestCommand, PlaytestCommandType, PlaytestEconomySnapshot, PlaytestLevelInfo,
  PlaytestLevelMode, PlaytestLevelsSnapshot, PlaytestLevelStatus, PlaytestResetScope, PlaytestState, SessionContext,
} from "@jumby/protocol";
export { JumbyError, isJumbyError, type JumbyDiagnostic, type JumbyErrorCode } from "./error";
export type { SaveOptions } from "./save";
export type { EconomyState, PurchaseItemOptions } from "./economy";
export type {
  DailyStreak, LevelDefinition, LevelMetricDirection, LevelMetrics, LevelMode, LevelRecord, LevelRewardedOptions,
  Levels, LevelsOptions, LevelStatus,
} from "./levels";
export type {
  Multiplayer, MultiplayerCreateRoomOptions, MultiplayerPlayer, MultiplayerQuickMatchOptions, MultiplayerRoom,
  MultiplayerRoomListing, MultiplayerState,
} from "./multiplayer";
export type { Playtest, PlaytestCurrencyGrant, PlaytestHandlers } from "./playtest";
export const SDK_VERSION = version;
export const DEFAULT_SHELL_ORIGIN = "https://jumby.games";
const DEFAULT_TIMEOUT_MS = 5_000;
const envelope = { channel: BRIDGE_CHANNEL, protocolVersion: PROTOCOL_VERSION };

export interface InitializeOptions {
  gameId: string;
  shellOrigin?: string;
  timeoutMs?: number;
  save?: SaveOptions;
  strict?: boolean;
  diagnostics?: boolean;
  onDiagnostic?: (diagnostic: JumbyDiagnostic) => void;
}

export interface JumbyModule<T> {
  create(sdk: Jumby): T;
}

type Pending = { reject(error: JumbyError): void };
type Handshake = Pending & {
  requestId: string;
  receive(message: InitializeResult): void;
};
type PendingRequest = Pending & {
  method: BridgeMethod;
  receive(message: BridgeResponse): void;
  started(): void;
};

export type JumbyEvent = GameLifecycleEvent | ShellControlEvent;

function validateOrigin(origin: string): string {
  try {
    const url = new URL(origin);
    if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === origin) return origin;
  } catch {
    // Invalid origins follow the same error path.
  }
  throw new JumbyError("INVALID_ORIGIN", "shellOrigin must be an exact HTTP(S) origin.");
}

function publicSession({ gameId, sessionId, locale, player, profile }: SessionContext): SessionContext {
  return Object.freeze({
    gameId,
    sessionId,
    ...(locale === undefined ? {} : { locale }),
    ...(profile === undefined ? {} : { profile: Object.freeze({
      playerId: profile.playerId, displayName: profile.displayName, avatarUrl: profile.avatarUrl,
    }) }),
    ...(player === undefined ? {} : {
      player: Object.freeze({
        id: player.id,
        ...(player.displayName === undefined ? {} : { displayName: player.displayName }),
      }),
    }),
  });
}

function fromBridgeError({ code, message }: BridgeError): JumbyError {
  return new JumbyError(code, message);
}

export class Jumby {
  readonly #events = new EventTarget();
  readonly #pending = new Map<string, PendingRequest>();
  #handshake?: Handshake;
  #session?: SessionContext;
  #strict = false;
  #onDiagnostic?: InitializeOptions["onDiagnostic"];
  #capabilities: readonly string[] = Object.freeze([]);
  #connection?: { frame: Window; parent: Window; origin: string; timeoutMs: number };
  #disposed = false;
  #unlockScroll?: () => void;
  #muted?: boolean;
  #shellPaused = false;
  readonly #lifecycle = new Lifecycle();
  readonly #modules = createModules(
    this,
    (error) => this.#dispatch({ type: "game.error", error }),
    (method, { code, message }) => {
      try {
        this.#onDiagnostic?.({ method, code, message, mode: this.mode });
      } catch {
        // Diagnostics must not interfere with optional fallbacks.
      }
    },
    (payload) => {
      if (!this.#connection || !this.#session || this.#disposed || !this.hasCapability(PLAYTEST_CAPABILITY)) return;
      try {
        this.#post({ ...envelope, sessionId: this.#session.sessionId, ...payload });
      } catch {
        // Playtest reporting must never disrupt live gameplay.
      }
    },
  );
  readonly save = this.#modules.save;
  readonly economy = this.#modules.economy;
  readonly levels = this.#modules.levels;
  readonly analytics = this.#modules.analytics;
  readonly ads = this.#modules.ads;
  readonly player = this.#modules.player;
  readonly share = this.#modules.share;
  readonly leaderboards = this.#modules.leaderboards;
  readonly multiplayer = this.#modules.multiplayer;
  readonly playtest = this.#modules.playtest;

  get mode(): "shell" | "standalone" | undefined {
    return this.#session ? (this.#connection ? "shell" : "standalone") : undefined;
  }

  get strict(): boolean {
    return this.#strict;
  }

  get gameId(): string | undefined {
    return this.#session?.gameId;
  }

  get session(): SessionContext | undefined {
    return this.#session;
  }

  get capabilities(): readonly string[] {
    return this.#capabilities;
  }

  hasCapability(capability: string): boolean {
    return this.#capabilities.includes(capability);
  }

  async initialize(options: InitializeOptions): Promise<SessionContext> {
    try {
      if (this.#disposed) throw new JumbyError("DISPOSED", "This SDK instance has been disposed.");
      if (this.#connection || this.#session) throw new JumbyError("ALREADY_INITIALIZED", "This SDK instance is already connecting or connected.");
      if (typeof options.gameId !== "string" || !options.gameId.trim()) {
        throw new JumbyError("INVALID_GAME_ID", "A game ID is required.");
      }
      const origin = validateOrigin(options.shellOrigin ?? DEFAULT_SHELL_ORIGIN);
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
        throw new JumbyError("INVALID_TIMEOUT", "timeoutMs must be a positive 32-bit integer.");
      }
      this.#modules.configureSave(options.save);
      this.#strict = options.strict === true;
      this.#onDiagnostic = options.onDiagnostic ?? (options.diagnostics === true
        ? (diagnostic) => console.warn("[Jumby]", diagnostic)
        : undefined);
      if (typeof window === "undefined" || window.parent === window) {
        this.#session = Object.freeze({ gameId: options.gameId, sessionId: `local:${options.gameId}` });
        return this.#session;
      }
      const frame = window;
      const requestId = this.#requestId(frame);
      const { gameId } = options;
      this.#connection = { frame, parent: frame.parent, origin, timeoutMs };
      frame.addEventListener("message", this.#receive);

      return await new Promise<SessionContext>((resolve, reject) => {
        const finish = () => {
          frame.clearTimeout(timer);
          this.#handshake = undefined;
        };
        const fail = (error: JumbyError) => {
          finish();
          this.#disconnect();
          reject(error);
        };
        const timer = frame.setTimeout(() => fail(new JumbyError("TIMEOUT", "The Jumby shell did not complete initialization.")), timeoutMs);
        this.#handshake = {
          requestId,
          reject: fail,
          receive: (message) => {
            if (!message.ok) return fail(fromBridgeError(message.error));
            if (message.session.gameId !== gameId) {
              return fail(new JumbyError("GAME_MISMATCH", "The Jumby shell returned a different game ID."));
            }
            finish();
            this.#session = publicSession(message.session);
            this.#capabilities = Object.freeze([...new Set(message.capabilities)]);
            this.#unlockScroll = lockFrameScroll(frame);
            if (this.hasCapability(PLAYTEST_CAPABILITY)) this.#modules.onPlaytestConnected();
            resolve(this.#session);
          },
        };
        try {
          this.#post({ ...envelope, type: "sdk.initialize", requestId, gameId, sdkVersion: SDK_VERSION });
        } catch (error) {
          fail(this.#sendError(error));
        }
      });
    } catch (error) {
      if (!this.#disposed && error instanceof JumbyError) {
        this.#dispatch({ type: "game.error", error: { code: error.code, message: error.message } });
      }
      throw error;
    }
  }

  on<Type extends JumbyEvent["type"]>(
    type: Type,
    listener: (event: Extract<JumbyEvent, { type: Type }>) => void,
  ): () => void {
    const handle: EventListener = (event) => listener((event as CustomEvent<Extract<JumbyEvent, { type: Type }>>).detail);
    this.#events.addEventListener(type, handle);
    return () => this.#events.removeEventListener(type, handle);
  }

  loadingStart(): void { this.report({ type: "game.loadingStart" }); }
  loadingProgress(progress: number): void { this.report({ type: "game.loadingProgress", progress }); }
  loadingFinished(): void { this.report({ type: "game.loadingFinished" }); }

  ready(): void {
    this.report({ type: "game.ready" });
  }

  start(): void { this.report({ type: "game.start" }); }
  pause(): void { this.report({ type: "game.pause" }); }
  resume(): void { this.report({ type: "game.resume" }); }
  over(): void { this.report({ type: "game.over" }); }
  restart(): void { this.report({ type: "game.restart" }); }
  error(error: BridgeError): void { this.report({ type: "game.error", error }); }

  report(event: GameLifecycleEvent): void {
    const { sessionId } = this.#requireSession();
    const message = { ...envelope, type: "sdk.lifecycle", sessionId, event };
    if (!isGameToShellMessage(message)) throw new JumbyError("INVALID_MESSAGE", "Invalid Jumby lifecycle event.");
    this.#lifecycle.advance(event, () => {
      if (this.#connection) this.#post(message);
    });
    this.#dispatch(event);
  }

  use<T>(module: JumbyModule<T>): T {
    return module.create(this);
  }

  async request<M extends BridgeMethod>(
    method: M,
    params: BridgeOperations[NoInfer<M>]["params"],
    options?: { onStart?: () => void; timeoutMs?: number },
  ): Promise<BridgeOperations[M]["result"]> {
    const { sessionId } = this.#requireSession();
    if (!this.hasCapability(method)) {
      throw new JumbyError("UNSUPPORTED_CAPABILITY", `The Jumby shell has not granted ${method}.`);
    }
    const connection = this.#connection;
    if (!connection) throw new JumbyError("RUNTIME_UNAVAILABLE", "The Jumby shell is not connected.");
    const { frame } = connection;
    const timeoutMs = options?.timeoutMs === undefined ? connection.timeoutMs : Math.max(connection.timeoutMs, options.timeoutMs);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs > 2_147_483_647) {
      throw new JumbyError("INVALID_TIMEOUT", "Request timeout must be a positive 32-bit integer.");
    }
    const requestId = this.#requestId(frame);
    return new Promise((resolve, reject) => {
      const finish = () => {
        frame.clearTimeout(timer);
        this.#pending.delete(requestId);
      };
      const fail = (error: JumbyError) => {
        finish();
        reject(error);
      };
      const timer = frame.setTimeout(() => fail(new JumbyError("TIMEOUT", `The Jumby shell did not respond to ${method}.`)), timeoutMs);
      let started = false;
      this.#pending.set(requestId, {
        method,
        reject: fail,
        started: () => {
          if (started) return;
          started = true;
          try {
            options?.onStart?.();
          } catch {
            this.#dispatch({ type: "game.error", error: { code: "CALLBACK_FAILED", message: "The ad onStart callback threw." } });
          }
        },
        receive: (message) => {
          if (!message.ok) return fail(fromBridgeError(message.error));
          finish();
          resolve(message.result as BridgeOperations[M]["result"]);
        },
      });
      try {
        this.#post({ ...envelope, type: "sdk.request", requestId, sessionId, method, params });
      } catch (error) {
        fail(this.#sendError(error));
      }
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#modules.dispose();
    const error = new JumbyError("DISPOSED", "This SDK instance has been disposed.");
    this.#handshake?.reject(error);
    for (const request of this.#pending.values()) request.reject(error);
    this.#disconnect();
    this.#session = undefined;
    this.#capabilities = Object.freeze([]);
  }

  #receive = (event: MessageEvent<unknown>): void => {
    const connection = this.#connection;
    if (!connection || event.origin !== connection.origin || event.source !== connection.parent) return;
    const message = event.data;
    if (!isShellToGameMessage(message)) return;
    if (message.type === "shell.initialize.result") {
      if (this.#handshake?.requestId === message.requestId) this.#handshake.receive(message);
      return;
    }
    if (message.sessionId !== this.#session?.sessionId) return;
    if (message.type === "shell.playtest") {
      if (this.hasCapability(PLAYTEST_CAPABILITY)) void this.#modules.handlePlaytestCommand(message);
      return;
    }
    if (message.type === "shell.lifecycle") {
      const control = message.event;
      if (control.type === "game.audioMute") {
        if (control.muted === this.#muted) return;
        this.#muted = control.muted;
      } else if (control.type === "game.pause" || control.type === "game.resume") {
        const paused = control.type === "game.pause";
        if (paused === this.#shellPaused) return;
        this.#shellPaused = paused;
      }
      this.#dispatch(control);
    } else {
      const request = this.#pending.get(message.requestId);
      if (request?.method !== message.method) return;
      if (message.type === "shell.request.progress") request.started();
      else request.receive(message);
    }
  };

  #post(message: unknown): void {
    const connection = this.#connection;
    if (!connection) throw new JumbyError("RUNTIME_UNAVAILABLE", "The Jumby shell is not connected.");
    if (!isGameToShellMessage(message)) throw new JumbyError("INVALID_MESSAGE", "Invalid Jumby bridge message.");
    try {
      connection.parent.postMessage(message, connection.origin);
    } catch (error) {
      throw this.#sendError(error);
    }
  }

  #sendError(error: unknown): JumbyError {
    return error instanceof JumbyError ? error : new JumbyError("SEND_FAILED", "Could not send a message to the Jumby shell.");
  }

  #requestId(frame: Window): string {
    return Array.from(frame.crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, "0")).join("");
  }

  #requireSession(): SessionContext {
    if (this.#disposed) throw new JumbyError("DISPOSED", "This SDK instance has been disposed.");
    if (!this.#session) throw new JumbyError("NOT_INITIALIZED", "Initialize the SDK before reporting events or making requests.");
    return this.#session;
  }

  #disconnect(): void {
    this.#unlockScroll?.();
    this.#unlockScroll = undefined;
    this.#connection?.frame.removeEventListener("message", this.#receive);
    this.#connection = undefined;
  }

  #dispatch(event: JumbyEvent): void {
    this.#events.dispatchEvent(new CustomEvent(event.type, { detail: event }));
  }
}

export const jumby = new Jumby();
export default jumby;
