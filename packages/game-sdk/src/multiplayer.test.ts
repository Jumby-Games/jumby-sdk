// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { isGameToShellMessage, type BridgeMethod, type BridgeOperations } from "@jumby/protocol";
import { Jumby } from "./index";

const gameId = "multiplayer-test";
const shellOrigin = "https://shell.example";
const envelope = { channel: "jumby", protocolVersion: 1, sessionId: "session" };
const capabilities = ["multiplayer.createRoom", "multiplayer.joinRoom", "multiplayer.quickMatch", "multiplayer.listRooms"] as const;
const ticket = {
  roomId: "room-id", code: "K7M4XP", wsUrl: "wss://mp.example/room?version=1&token=old",
  token: "a+b? c", shareUrl: "https://jumby.gg/game?room=K7M4XP", playerId: "self",
};
const freshTicket = { ...ticket, wsUrl: "wss://mp.example/reconnect?version=2", token: "fresh+a/b" };
const self = { id: ticket.playerId, displayName: "Pat", avatarUrl: null, isHost: true, state: {} };
const other = { id: "other", displayName: "Riley", avatarUrl: null, isHost: false, state: {} };
const welcome = {
  type: "welcome", roomId: ticket.roomId, code: ticket.code, selfId: self.id, hostId: self.id,
  players: [self, other], state: { nested: { score: 1 } },
};

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readonly sent: unknown[] = [];
  readyState = FakeSocket.OPEN;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(value: string) { this.sent.push(JSON.parse(value)); }
  raw(data: unknown) { this.onmessage?.({ data }); }
  receive(value: unknown) { this.raw(JSON.stringify(value)); }
  close(reason = "") {
    this.readyState = 3;
    this.onclose?.({ reason });
  }
}

class FakeChannel {
  static instances = new Set<FakeChannel>();
  onmessage?: (event: { data: unknown }) => void;
  constructor(readonly name: string) { FakeChannel.instances.add(this); }
  postMessage(data: unknown) {
    for (const channel of FakeChannel.instances) {
      if (channel !== this && channel.name === this.name) {
        const copy = structuredClone(data);
        queueMicrotask(() => { if (FakeChannel.instances.has(channel)) channel.onmessage?.({ data: copy }); });
      }
    }
  }
  close() { FakeChannel.instances.delete(this); }
}

const instances: Jumby[] = [];
const frames: HTMLIFrameElement[] = [];
function sdkInstance() {
  const sdk = new Jumby();
  instances.push(sdk);
  return sdk;
}

async function shell(granted: readonly BridgeMethod[] = capabilities) {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  frames.push(iframe);
  const frame = iframe.contentWindow!;
  const parent = frame.parent;
  const post = vi.spyOn(parent, "postMessage").mockImplementation(() => {});
  vi.stubGlobal("window", frame);
  vi.stubGlobal("WebSocket", FakeSocket);
  const sdk = sdkInstance();
  const initializing = sdk.initialize({ gameId, shellOrigin });
  function lastRequest() {
    const message: unknown = post.mock.lastCall?.[0];
    if (!isGameToShellMessage(message) || message.type !== "sdk.request") throw new Error("Expected bridge request");
    return message;
  }
  function receive(data: unknown) {
    frame.dispatchEvent(new MessageEvent("message", { data, origin: shellOrigin, source: parent }));
  }
  receive({
    ...envelope, type: "shell.initialize.result", requestId: post.mock.lastCall?.[0].requestId, ok: true,
    session: { gameId, sessionId: envelope.sessionId }, capabilities: granted,
  });
  await initializing;
  function reply<M extends BridgeMethod>(method: M, result: BridgeOperations[M]["result"]) {
    receive({ ...envelope, type: "shell.response", requestId: lastRequest().requestId, method, ok: true, result });
  }
  return { sdk, post, reply, lastRequest, receive };
}

async function local(id = gameId) {
  const sdk = sdkInstance();
  await sdk.initialize({ gameId: id });
  return sdk;
}

afterEach(() => {
  for (const sdk of instances.splice(0)) sdk.dispose();
  for (const frame of frames.splice(0)) frame.remove();
  for (const channel of FakeChannel.instances) channel.close();
  FakeSocket.instances.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("multiplayer in the shell", () => {
  it("gates optional methods and fails open only for unavailable bridge errors", async () => {
    const { sdk, post, lastRequest, receive } = await shell(["multiplayer.joinRoom"]);
    await expect(sdk.multiplayer.createRoom()).resolves.toBeNull();
    await expect(sdk.multiplayer.quickMatch()).resolves.toBeNull();
    await expect(sdk.multiplayer.listRooms()).resolves.toEqual([]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(0);
    for (const code of ["NOT_IMPLEMENTED", "ROOM_FULL"]) {
      const joining = sdk.multiplayer.joinRoom(ticket.code);
      receive({
        ...envelope, type: "shell.response", requestId: lastRequest().requestId,
        method: "multiplayer.joinRoom", ok: false, error: { code, message: code },
      });
      if (code === "NOT_IMPLEMENTED") await expect(joining).resolves.toBeNull();
      else await expect(joining).rejects.toMatchObject({ code });
    }
  });

  it("sends all wire operations and waits for the matching WebSocket welcome", async () => {
    const { sdk, lastRequest, reply } = await shell();
    const listing = { id: ticket.roomId, code: ticket.code, maxPlayers: 2, playerCount: 1, metadata: { mode: "duel" } };
    const list = sdk.multiplayer.listRooms();
    expect(lastRequest()).toMatchObject({ method: "multiplayer.listRooms", params: null });
    reply("multiplayer.listRooms", { rooms: [listing] });
    await expect(list).resolves.toEqual([listing]);
    const create = { maxPlayers: 2, isPublic: true, metadata: { map: "arena" } };
    for (const [promise, method, params] of [
      [() => sdk.multiplayer.createRoom(create), "multiplayer.createRoom", create],
      [() => sdk.multiplayer.joinRoom(ticket.code), "multiplayer.joinRoom", { codeOrRoomId: ticket.code }],
      [() => sdk.multiplayer.quickMatch({ maxPlayers: 2, mode: "duel" }), "multiplayer.quickMatch", { maxPlayers: 2, metadata: { mode: "duel" } }],
    ] as const) {
      const socketCount = FakeSocket.instances.length;
      const opened = promise();
      const resolved = vi.fn();
      void opened.then(resolved);
      expect(lastRequest()).toMatchObject({ method, params });
      reply(method, ticket);
      await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(socketCount + 1));
      const socket = FakeSocket.instances[socketCount];
      const url = new URL(socket.url);
      expect(url.searchParams.getAll("token")).toEqual([ticket.token]);
      expect(url.searchParams.get("version")).toBe("1");
      socket.receive({ ...welcome, selfId: other.id });
      await Promise.resolve();
      expect(resolved).not.toHaveBeenCalled();
      socket.receive(welcome);
      const room = (await opened)!;
      expect(room).toMatchObject({ id: ticket.roomId, code: ticket.code, shareUrl: ticket.shareUrl, selfId: self.id, isHost: true });
      room.leave();
      expect(socket.readyState).toBe(3);
    }
  });

  it("dispatches valid frames, ignores malformed frames, and serializes room commands", async () => {
    const { sdk, reply } = await shell();
    const opened = sdk.multiplayer.createRoom();
    reply("multiplayer.createRoom", ticket);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const [socket] = FakeSocket.instances;
    socket.receive(welcome);
    const room = (await opened)!;
    const message = vi.fn();
    const state = vi.fn();
    const players = vi.fn();
    const host = vi.fn();
    const error = vi.fn();
    sdk.on("game.error", error);
    const unsubscribe = room.onMessage(message);
    room.onStateChange(state);
    room.onPlayersChange(players);
    room.onHostChange(host);
    socket.raw("not json");
    socket.raw(new Uint8Array([1]));
    socket.receive({ type: "message", event: "hit" });
    expect(message).not.toHaveBeenCalled();
    socket.receive({ type: "message", event: "hit", payload: { damage: 10 }, fromId: other.id });
    expect(message).toHaveBeenCalledExactlyOnceWith("hit", { damage: 10 }, other.id);
    unsubscribe();
    socket.receive({ type: "message", event: "hit", payload: 0, fromId: other.id });
    expect(message).toHaveBeenCalledTimes(1);
    socket.receive({ type: "state_changed", state: { round: 2 }, patch: { round: 2 } });
    socket.receive({ type: "players_changed", players: [{ ...self, state: { ready: true } }, other] });
    socket.receive({ type: "host_changed", hostId: other.id });
    socket.receive({ type: "error", code: "RATE_LIMITED", message: "Slow down" });
    expect(state).toHaveBeenCalledExactlyOnceWith({ round: 2 }, { round: 2 });
    expect(players).toHaveBeenCalledWith([expect.objectContaining({ state: { ready: true } }), other]);
    expect(host).toHaveBeenCalledExactlyOnceWith(other.id, false);
    expect(error).toHaveBeenCalledExactlyOnceWith({ type: "game.error", error: { code: "RATE_LIMITED", message: "Slow down" } });
    expect(room.players.find(({ isHost }) => isHost)?.id).toBe(other.id);
    expect(room.state).toEqual({ round: 2 });
    expect(() => room.send("oversized", "€".repeat(1400))).toThrow(expect.objectContaining({ code: "MESSAGE_TOO_LARGE" }));
    expect(() => room.send("invalid", NaN)).toThrow(expect.objectContaining({ code: "INVALID_MESSAGE" }));
    room.send("input", { dx: 1 });
    room.sendTo(other.id, "hit", null);
    room.setState({ phase: "playing" });
    room.setPlayerState({ ready: true });
    room.lock();
    expect(socket.sent).toEqual([
      { type: "send", event: "input", payload: { dx: 1 } },
      { type: "send", event: "hit", payload: null, targetId: other.id },
      { type: "set_state", patch: { phase: "playing" } },
      { type: "set_player_state", patch: { ready: true } },
      { type: "lock" },
    ]);
  });

  it("pings, reconnects with increasing delays, refreshes the room, and cancels retries on leave", async () => {
    vi.useFakeTimers();
    const { sdk, reply, lastRequest } = await shell();
    const opened = sdk.multiplayer.createRoom();
    reply("multiplayer.createRoom", ticket);
    await vi.advanceTimersByTimeAsync(0);
    const [socket] = FakeSocket.instances;
    socket.receive(welcome);
    const room = (await opened)!;
    const disconnect = vi.fn();
    const host = vi.fn();
    const state = vi.fn();
    room.onDisconnect(disconnect);
    room.onHostChange(host);
    room.onStateChange(state);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(socket.sent).toEqual([{ type: "ping" }]);
    socket.receive({ type: "pong" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(disconnect).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 300_000);
    socket.close("network split");
    expect(disconnect).toHaveBeenCalledExactlyOnceWith("network split");
    expect(() => room.send("input", null)).toThrow(expect.objectContaining({ code: "ROOM_DISCONNECTED" }));
    await vi.advanceTimersByTimeAsync(249);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(lastRequest()).toMatchObject({ method: "multiplayer.joinRoom", params: { codeOrRoomId: ticket.roomId } });
    expect(FakeSocket.instances).toHaveLength(1);
    reply("multiplayer.joinRoom", freshTicket);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.instances[1].close();
    await vi.advanceTimersByTimeAsync(499);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    const reconnected = FakeSocket.instances[2];
    expect(new URL(reconnected.url).pathname).toBe("/reconnect");
    expect(new URL(reconnected.url).searchParams.get("version")).toBe("2");
    expect(new URL(reconnected.url).searchParams.get("token")).toBe(freshTicket.token);
    reconnected.receive({ ...welcome, hostId: other.id, state: { round: 3 } });
    expect(room.state).toEqual({ round: 3 });
    expect(state).toHaveBeenCalledExactlyOnceWith({ round: 3 }, { round: 3 });
    expect(host).toHaveBeenCalledExactlyOnceWith(other.id, false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(disconnect).toHaveBeenLastCalledWith("Multiplayer heartbeat timed out.");
    room.leave();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSocket.instances).toHaveLength(3);
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it("retries unavailable or mismatched refreshes and ignores a ticket arriving after leave", async () => {
    vi.useFakeTimers();
    const { sdk, reply, lastRequest, receive } = await shell();
    const opened = sdk.multiplayer.joinRoom(ticket.code);
    reply("multiplayer.joinRoom", ticket);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.instances[0].receive(welcome);
    const room = (await opened)!;
    FakeSocket.instances[0].close();
    await vi.advanceTimersByTimeAsync(250);
    const first = lastRequest().requestId;
    receive({
      ...envelope, type: "shell.response", requestId: first, method: "multiplayer.joinRoom",
      ok: false, error: { code: "UNAVAILABLE", message: "Try again" },
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(lastRequest().requestId).not.toBe(first);
    expect(FakeSocket.instances).toHaveLength(1);
    for (const [mismatch, delay] of [
      [{ roomId: "other-room" }, 1_000], [{ playerId: "other-player" }, 2_000], [{ code: "OTHER" }, 2_000],
    ] as const) {
      const requestId = lastRequest().requestId;
      reply("multiplayer.joinRoom", { ...freshTicket, ...mismatch });
      await vi.advanceTimersByTimeAsync(delay);
      expect(lastRequest().requestId).not.toBe(requestId);
      expect(FakeSocket.instances).toHaveLength(1);
    }
    receive({
      ...envelope, type: "shell.response", requestId: lastRequest().requestId, method: "multiplayer.joinRoom",
      ok: false, error: { code: "MULTIPLAYER_UNAVAILABLE", message: "Try again" },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    room.leave();
    reply("multiplayer.joinRoom", freshTicket);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it.each(["ROOM_NOT_FOUND", "ROOM_FULL", "ROOM_LOCKED"])("ends reconnect immediately on %s", async (code) => {
    vi.useFakeTimers();
    const { sdk, post, reply, lastRequest, receive } = await shell();
    const report = vi.fn();
    sdk.on("game.error", report);
    const opened = sdk.multiplayer.createRoom();
    reply("multiplayer.createRoom", ticket);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.instances[0].receive(welcome);
    await opened;
    FakeSocket.instances[0].close();
    await vi.advanceTimersByTimeAsync(250);
    const error = { code, message: "Cannot rejoin room" };
    receive({ ...envelope, type: "shell.response", requestId: lastRequest().requestId, method: "multiplayer.joinRoom", ok: false, error });
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledExactlyOnceWith({ type: "game.error", error });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(post).toHaveBeenCalledTimes(3);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("bounds the reconnect window even while a refresh request is pending", async () => {
    vi.useFakeTimers();
    const { sdk, reply } = await shell();
    const report = vi.fn();
    sdk.on("game.error", report);
    const opened = sdk.multiplayer.createRoom();
    reply("multiplayer.createRoom", ticket);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.instances[0].receive(welcome);
    await opened;
    FakeSocket.instances[0].close();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      type: "game.error", error: { code: "ROOM_CONNECTION_FAILED", message: "Could not connect to the multiplayer room." },
    });
    reply("multiplayer.joinRoom", freshTicket);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("rejects a rejected or abandoned welcome, and bounds connection attempts", async () => {
    vi.useFakeTimers();
    const { sdk, reply } = await shell();
    const joining = sdk.multiplayer.joinRoom(ticket.code);
    const denied = expect(joining).rejects.toMatchObject({ code: "INVALID_TICKET" });
    reply("multiplayer.joinRoom", ticket);
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.instances[0].receive({ type: "error", code: "INVALID_TICKET", message: "Invalid ticket" });
    await denied;
    const late = sdk.multiplayer.joinRoom(ticket.code);
    const timedOut = expect(late).rejects.toMatchObject({ code: "ROOM_CONNECTION_FAILED" });
    reply("multiplayer.joinRoom", ticket);
    await vi.advanceTimersByTimeAsync(10_000);
    await timedOut;
    const pending = sdk.multiplayer.joinRoom(ticket.code);
    const cancelled = expect(pending).rejects.toMatchObject({ code: "ROOM_LEFT" });
    reply("multiplayer.joinRoom", ticket);
    await vi.advanceTimersByTimeAsync(0);
    sdk.dispose();
    await cancelled;
    expect(FakeSocket.instances.every(({ readyState }) => readyState === 3)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("standalone multiplayer", () => {
  it("discovers, joins, syncs, locks, and hands off a room across SDK instances", async () => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    const [host, guest, isolated] = await Promise.all([local(), local(), local("other-game")]);
    const room = (await host.multiplayer.createRoom({ isPublic: true, maxPlayers: 2, metadata: { mode: "duel" } }))!;
    expect(room.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(room.isHost).toBe(true);
    await expect(isolated.multiplayer.listRooms()).resolves.toEqual([]);
    await expect(guest.multiplayer.listRooms()).resolves.toEqual([
      { id: room.id, code: room.code, playerCount: 1, maxPlayers: 2, metadata: { mode: "duel" } },
    ]);
    const joined = (await guest.multiplayer.quickMatch())!;
    expect(joined.id).toBe(room.id);
    expect(new URL(joined.shareUrl).searchParams.get("room")).toBe(room.code);
    expect(joined.isHost).toBe(false);
    await expect(guest.multiplayer.listRooms()).resolves.toEqual([]);
    await expect(guest.multiplayer.joinRoom(room.code)).rejects.toMatchObject({ code: "ROOM_FULL" });

    const incoming = vi.fn();
    const echoed = vi.fn();
    const state = vi.fn();
    const players = vi.fn();
    const hostChanged = vi.fn(() => expect(joined.players.map(({ id }) => id)).toEqual([joined.selfId]));
    joined.onMessage(incoming);
    room.onMessage(echoed);
    joined.onStateChange(state);
    room.onPlayersChange(players);
    joined.onHostChange(hostChanged);
    room.send("input", { x: 1 });
    joined.sendTo(room.selfId, "hit", 3);
    joined.setPlayerState({ ready: true });
    room.setState({ round: 1, nested: { a: true } });
    room.setState({ nested: { b: true } });
    await vi.waitFor(() => {
      expect(incoming).toHaveBeenCalledExactlyOnceWith("input", { x: 1 }, room.selfId);
      expect(echoed).toHaveBeenCalledExactlyOnceWith("hit", 3, joined.selfId);
      expect(players).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: joined.selfId, state: { ready: true } })]));
      expect(state).toHaveBeenLastCalledWith({ round: 1, nested: { b: true } }, { nested: { b: true } });
    });
    host.dispose();
    await vi.waitFor(() => expect(hostChanged).toHaveBeenCalledExactlyOnceWith(joined.selfId, true));
    expect(joined.players.map(({ id }) => id)).toEqual([joined.selfId]);
    expect(joined.state).toEqual({ round: 1, nested: { b: true } });
    joined.lock();
    await expect(guest.multiplayer.joinRoom(room.id)).rejects.toMatchObject({ code: "ROOM_LOCKED" });
    await expect(guest.multiplayer.listRooms()).resolves.toEqual([]);
    guest.dispose();
    expect(FakeChannel.instances.size).toBe(0);
  });

  it("keeps private rooms out of discovery and creates public rooms for unmatched quick matches", async () => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    const [a, b] = await Promise.all([local(), local()]);
    const privateRoom = (await a.multiplayer.createRoom())!;
    await expect(b.multiplayer.listRooms()).resolves.toEqual([]);
    const guest = (await b.multiplayer.joinRoom(privateRoom.code.toLowerCase()))!;
    expect(guest.id).toBe(privateRoom.id);
    guest.leave();
    await vi.waitFor(() => expect(privateRoom.players).toHaveLength(1));
    const matched = (await b.multiplayer.quickMatch({ mode: "duel" }))!;
    expect(matched.isHost).toBe(true);
    await expect(a.multiplayer.listRooms()).resolves.toEqual([
      { id: matched.id, code: matched.code, playerCount: 1, maxPlayers: 4, metadata: { mode: "duel" } },
    ]);
    await expect(a.multiplayer.joinRoom("missing")).rejects.toMatchObject({ code: "ROOM_NOT_FOUND" });
  });

  it("returns unavailable fallbacks when the browser lacks BroadcastChannel", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const { multiplayer } = await local();
    await expect(multiplayer.createRoom()).resolves.toBeNull();
    await expect(multiplayer.listRooms()).resolves.toEqual([]);
  });
});
