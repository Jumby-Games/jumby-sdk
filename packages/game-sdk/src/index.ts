import {
  BRIDGE_CHANNEL,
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
} from "@jumby/protocol";
import { version } from "../package.json";

export type { GameLifecycleEvent, SessionContext } from "@jumby/protocol";
export const SDK_VERSION = version;
export const DEFAULT_SHELL_ORIGIN = "https://jumby.gg";
const DEFAULT_TIMEOUT_MS = 5_000;
const envelope = { channel: BRIDGE_CHANNEL, protocolVersion: PROTOCOL_VERSION };

export interface InitializeOptions {
  gameId: string;
  shellOrigin?: string;
  timeoutMs?: number;
}

export interface JumbyModule<T> {
  create(sdk: Jumby): T;
}

export class JumbyError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "JumbyError";
  }
}

type Pending = { reject(error: JumbyError): void };
type Handshake = Pending & {
  requestId: string;
  receive(message: InitializeResult): void;
};
type PendingRequest = Pending & {
  method: BridgeMethod;
  receive(message: BridgeResponse): void;
};

function validateOrigin(origin: string): string {
  try {
    const url = new URL(origin);
    if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === origin) return origin;
  } catch {
    // Invalid origins follow the same error path.
  }
  throw new JumbyError("INVALID_ORIGIN", "shellOrigin must be an exact HTTP(S) origin.");
}

function publicSession({ gameId, sessionId, locale, player }: SessionContext): SessionContext {
  return Object.freeze({
    gameId,
    sessionId,
    ...(locale === undefined ? {} : { locale }),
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
  #capabilities: readonly string[] = Object.freeze([]);
  #connection?: { frame: Window; parent: Window; origin: string; timeoutMs: number };
  #disposed = false;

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
      if (this.#connection) throw new JumbyError("ALREADY_INITIALIZED", "This SDK instance is already connecting or connected.");
      if (typeof options.gameId !== "string" || !options.gameId.trim()) {
        throw new JumbyError("INVALID_GAME_ID", "A game ID is required.");
      }
      const origin = validateOrigin(options.shellOrigin ?? DEFAULT_SHELL_ORIGIN);
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
        throw new JumbyError("INVALID_TIMEOUT", "timeoutMs must be a positive 32-bit integer.");
      }
      if (typeof window === "undefined" || window.parent === window) {
        throw new JumbyError("RUNTIME_UNAVAILABLE", "The Jumby player shell must embed this game in an iframe.");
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

  on<Type extends GameLifecycleEvent["type"]>(
    type: Type,
    listener: (event: Extract<GameLifecycleEvent, { type: Type }>) => void,
  ): () => void {
    const handle: EventListener = (event) => listener((event as CustomEvent<Extract<GameLifecycleEvent, { type: Type }>>).detail);
    this.#events.addEventListener(type, handle);
    return () => this.#events.removeEventListener(type, handle);
  }

  ready(): void {
    this.report({ type: "game.ready" });
  }

  report(event: GameLifecycleEvent): void {
    const { sessionId } = this.#requireSession();
    this.#post({ ...envelope, type: "sdk.lifecycle", sessionId, event });
    this.#dispatch(event);
  }

  use<T>(module: JumbyModule<T>): T {
    return module.create(this);
  }

  async request<M extends BridgeMethod>(
    method: M,
    params: BridgeOperations[NoInfer<M>]["params"],
  ): Promise<BridgeOperations[M]["result"]> {
    const { sessionId } = this.#requireSession();
    if (!this.hasCapability(method)) {
      throw new JumbyError("UNSUPPORTED_CAPABILITY", `The Jumby shell has not granted ${method}.`);
    }
    const connection = this.#connection;
    if (!connection) throw new JumbyError("RUNTIME_UNAVAILABLE", "The Jumby shell is not connected.");
    const { frame, timeoutMs } = connection;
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
      this.#pending.set(requestId, {
        method,
        reject: fail,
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
    if (message.type === "shell.lifecycle") {
      this.#dispatch(message.event);
    } else {
      const request = this.#pending.get(message.requestId);
      if (request?.method === message.method) request.receive(message);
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
    this.#connection?.frame.removeEventListener("message", this.#receive);
    this.#connection = undefined;
  }

  #dispatch(event: GameLifecycleEvent): void {
    this.#events.dispatchEvent(new CustomEvent(event.type, { detail: event }));
  }
}
