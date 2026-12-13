import {
  isMultiplayerClientFrame,
  type BridgeError,
  type JsonValue,
  type MultiplayerClientFrame,
  type MultiplayerPlayer,
  type MultiplayerServerFrame,
  type MultiplayerState,
} from "@jumby/protocol";
import { JumbyError } from "./error";

type RoomEvents = {
  message: [event: string, payload: JsonValue, fromPlayerId: string];
  state: [state: Readonly<MultiplayerState>, patch: Readonly<MultiplayerState>];
  players: [players: readonly MultiplayerPlayer[]];
  host: [newHostId: string, amIHost: boolean];
  disconnect: [reason: string];
};

type Listener<T extends keyof RoomEvents> = (...args: RoomEvents[T]) => void;

export interface MultiplayerRoom {
  readonly id: string;
  readonly code: string;
  readonly shareUrl: string;
  readonly selfId: string;
  readonly isHost: boolean;
  readonly players: readonly MultiplayerPlayer[];
  readonly state: Readonly<MultiplayerState>;
  send(event: string, payload: JsonValue): void;
  sendTo(playerId: string, event: string, payload: JsonValue): void;
  setState(patch: MultiplayerState): void;
  setPlayerState(patch: MultiplayerState): void;
  lock(): void;
  leave(): void;
  onMessage(listener: Listener<"message">): () => void;
  onStateChange(listener: Listener<"state">): () => void;
  onPlayersChange(listener: Listener<"players">): () => void;
  onHostChange(listener: Listener<"host">): () => void;
  onDisconnect(listener: Listener<"disconnect">): () => void;
}

export interface RoomTransport {
  send(encoded: string): void;
  close(): void;
}

export function fitsStateLimit(state: MultiplayerState): boolean {
  return new TextEncoder().encode(JSON.stringify(state)).byteLength <= 32 * 1024;
}

function freezeJson<T extends JsonValue>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeJson);
    Object.freeze(value);
  }
  return value;
}

export class RoomClient implements MultiplayerRoom {
  #id = "";
  #code = "";
  #selfId = "";
  #hostId = "";
  #players: readonly MultiplayerPlayer[] = Object.freeze([]);
  #state: Readonly<MultiplayerState> = Object.freeze({});
  #events = new EventTarget();
  #transport?: RoomTransport;
  #resolve!: (room: MultiplayerRoom) => void;
  #reject!: (error: JumbyError) => void;
  #closed = false;
  #connected = false;
  readonly ready = new Promise<MultiplayerRoom>((resolve, reject) => {
    this.#resolve = resolve;
    this.#reject = reject;
  });

  constructor(
    private readonly inviteUrl: string | ((code: string) => string),
    private readonly onClose: () => void,
    private readonly reportError: (error: BridgeError) => void,
  ) {}

  get id() { return this.#id; }
  get code() { return this.#code; }
  get shareUrl() { return typeof this.inviteUrl === "string" ? this.inviteUrl : this.inviteUrl(this.code); }
  get selfId() { return this.#selfId; }
  get isHost() { return this.#hostId === this.#selfId; }
  get players() { return this.#players; }
  get state() { return this.#state; }

  attach(transport: RoomTransport): void {
    if (this.#closed) transport.close();
    else this.#transport = transport;
  }

  receive(frame: MultiplayerServerFrame): void {
    if (this.#closed) return;
    if (frame.type === "error") {
      const { code, message } = frame;
      if (!this.#id) this.fail(new JumbyError(code, message));
      else this.reportError({ code, message });
      return;
    }
    if (frame.type === "welcome") {
      const reconnect = Boolean(this.#id);
      const hostChanged = this.#hostId !== frame.hostId;
      this.#id = frame.roomId;
      this.#code = frame.code;
      this.#selfId = frame.selfId;
      this.#hostId = frame.hostId;
      this.#replacePlayers(frame.players, frame.hostId);
      this.#state = freezeJson(frame.state);
      this.#connected = true;
      if (reconnect) {
        this.#emit("state", this.state, this.state);
        this.#emit("players", this.players);
        if (hostChanged) this.#emit("host", this.#hostId, this.isHost);
      } else {
        this.#resolve(this);
      }
      return;
    }
    if (!this.#connected) return;
    switch (frame.type) {
      case "message":
        this.#emit("message", frame.event, frame.payload, frame.fromId);
        break;
      case "state_changed":
        this.#state = freezeJson(frame.state);
        this.#emit("state", this.state, freezeJson(frame.patch));
        break;
      case "players_changed":
        this.#replacePlayers(frame.players);
        this.#emit("players", this.players);
        break;
      case "host_changed": {
        if (this.#hostId === frame.hostId) break;
        this.#hostId = frame.hostId;
        this.#replacePlayers(this.players, frame.hostId);
        this.#emit("host", this.#hostId, this.isHost);
        break;
      }
    }
  }

  disconnected(reason: string): void {
    if (this.#closed || !this.#connected) return;
    this.#connected = false;
    this.#emit("disconnect", reason);
  }

  fail(error: JumbyError): void {
    if (this.#closed) return;
    if (this.#id) this.reportError({ code: error.code, message: error.message });
    this.#close(error);
  }

  send(event: string, payload: JsonValue): void { this.#send({ type: "send", event, payload }); }
  sendTo(targetId: string, event: string, payload: JsonValue): void { this.#send({ type: "send", event, payload, targetId }); }
  setState(patch: MultiplayerState): void { this.#send({ type: "set_state", patch }); }
  setPlayerState(patch: MultiplayerState): void { this.#send({ type: "set_player_state", patch }); }
  lock(): void { this.#send({ type: "lock" }); }
  leave(): void { this.#close(new JumbyError("ROOM_LEFT", "The multiplayer room was left.")); }

  onMessage(listener: Listener<"message">): () => void { return this.#on("message", listener); }
  onStateChange(listener: Listener<"state">): () => void { return this.#on("state", listener); }
  onPlayersChange(listener: Listener<"players">): () => void { return this.#on("players", listener); }
  onHostChange(listener: Listener<"host">): () => void { return this.#on("host", listener); }
  onDisconnect(listener: Listener<"disconnect">): () => void { return this.#on("disconnect", listener); }

  #close(error: JumbyError): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#connected = false;
    this.#events = new EventTarget();
    if (!this.#id) this.#reject(error);
    this.#transport?.close();
    this.onClose();
  }

  #replacePlayers(players: readonly MultiplayerPlayer[], hostId?: string): void {
    this.#players = Object.freeze(players.map(({ id, displayName, avatarUrl, isHost, state }) =>
      Object.freeze({ id, displayName, avatarUrl, isHost: hostId === undefined ? isHost : id === hostId, state: freezeJson(state) })));
  }

  #send(frame: MultiplayerClientFrame): void {
    if (!isMultiplayerClientFrame(frame)) throw new JumbyError("INVALID_MESSAGE", "Invalid multiplayer frame.");
    if (!this.#connected || !this.#transport) throw new JumbyError("ROOM_DISCONNECTED", "The multiplayer room is not connected.");
    const encoded = JSON.stringify(frame);
    if (new TextEncoder().encode(encoded).byteLength > 4 * 1024) {
      throw new JumbyError("MESSAGE_TOO_LARGE", "The multiplayer frame exceeds the size limit.");
    }
    this.#transport.send(encoded);
  }

  #on<T extends keyof RoomEvents>(type: T, listener: Listener<T>): () => void {
    if (this.#closed) return () => {};
    const events = this.#events;
    const handle = (event: Event) => listener(...(event as CustomEvent<RoomEvents[T]>).detail);
    events.addEventListener(type, handle);
    return () => events.removeEventListener(type, handle);
  }

  #emit<T extends keyof RoomEvents>(type: T, ...args: RoomEvents[T]): void {
    this.#events.dispatchEvent(new CustomEvent(type, { detail: args }));
  }
}
