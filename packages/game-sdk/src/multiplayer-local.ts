import {
  isMultiplayerClientFrame,
  isMultiplayerServerFrame,
  type MultiplayerClientFrame,
  type MultiplayerCreateRoomOptions,
  type MultiplayerPlayer,
  type MultiplayerRoomListing,
  type MultiplayerServerFrame,
  type MultiplayerState,
} from "@jumby/protocol";
import { JumbyError } from "./error";
import { fitsStateLimit, type RoomClient } from "./multiplayer-room";

type Snapshot = Omit<MultiplayerRoomListing, "playerCount"> & {
  isPublic: boolean;
  locked: boolean;
  players: MultiplayerPlayer[];
  state: MultiplayerState;
};

type LocalMessage =
  | { type: "discover"; requestId: string }
  | { type: "listing"; requestId: string; listing: MultiplayerRoomListing }
  | { type: "join"; codeOrRoomId: string; playerId: string }
  | { type: "leave"; roomId: string; playerId: string }
  | { type: "client"; roomId: string; playerId: string; frame: MultiplayerClientFrame }
  | { type: "server"; roomId: string; hostId: string; targetId?: string; frame: MultiplayerServerFrame }
  | { type: "handoff"; hostId: string; snapshot: Snapshot };

const discoveryMs = 75;
const joinTimeoutMs = 500;
const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function localChannel(gameId: string): BroadcastChannel {
  return new BroadcastChannel(`jumby:multiplayer:v1:${gameId}`);
}

function id(): string {
  return globalThis.crypto.randomUUID();
}

function newCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (part) => codeAlphabet[part % codeAlphabet.length]).join("");
}

function player(playerId: string, isHost: boolean): MultiplayerPlayer {
  return { id: playerId, displayName: "Local Player", avatarUrl: null, isHost, state: {} };
}

export interface LocalDiscovery {
  result: Promise<MultiplayerRoomListing[]>;
  cancel(): void;
}

export function discoverRooms(gameId: string): LocalDiscovery {
  const channel = localChannel(gameId);
  const requestId = id();
  const rooms = new Map<string, MultiplayerRoomListing>();
  let finish!: () => void;
  const result = new Promise<MultiplayerRoomListing[]>((resolve) => {
    finish = () => {
      clearTimeout(timer);
      channel.close();
      resolve([...rooms.values()]);
    };
    channel.onmessage = ({ data }: MessageEvent<LocalMessage>) => {
      if (data?.type === "listing" && data.requestId === requestId) rooms.set(data.listing.id, data.listing);
    };
    const timer = setTimeout(finish, discoveryMs);
    channel.postMessage({ type: "discover", requestId } satisfies LocalMessage);
  });
  return { result, cancel: finish };
}

export function createLocalRoom(options: MultiplayerCreateRoomOptions): Snapshot {
  return {
    id: id(), code: newCode(), maxPlayers: options.maxPlayers ?? 4,
    isPublic: options.isPublic ?? false, metadata: structuredClone(options.metadata ?? {}),
    locked: false, players: [], state: {},
  };
}

export function connectLocalRoom(
  room: RoomClient,
  gameId: string,
  entry: { create: Snapshot } | { join: string },
): void {
  const channel = localChannel(gameId);
  const selfId = id();
  let roomId: string | undefined;
  let hostId: string | undefined;
  let hosted: Snapshot | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function post(message: LocalMessage) { channel.postMessage(message); }

  function sendServer(frame: MultiplayerServerFrame, targetId?: string) {
    if (!roomId) return;
    post({ type: "server", roomId, hostId: selfId, frame, targetId });
    if (targetId === undefined || targetId === selfId) room.receive(frame);
  }

  function welcome(snapshot: Snapshot, targetId: string): void {
    sendServer({
      type: "welcome", roomId: snapshot.id, code: snapshot.code, selfId: targetId,
      hostId: selfId, players: snapshot.players, state: snapshot.state,
    }, targetId);
  }

  function addPlayer(playerId: string) {
    if (!hosted) return;
    if (hosted.locked || hosted.players.length >= hosted.maxPlayers) {
      sendServer(hosted.locked
        ? { type: "error", code: "ROOM_LOCKED", message: "The multiplayer room is locked." }
        : { type: "error", code: "ROOM_FULL", message: "The multiplayer room is full." }, playerId);
      return;
    }
    hosted.players = [...hosted.players, player(playerId, false)];
    welcome(hosted, playerId);
    sendServer({ type: "players_changed", players: hosted.players });
  }

  function clientFrame(playerId: string, frame: MultiplayerClientFrame) {
    const snapshot = hosted;
    if (!snapshot?.players.some(({ id }) => id === playerId)) return;
    switch (frame.type) {
      case "send": {
        const message = { type: "message", event: frame.event, payload: frame.payload, fromId: playerId } as const;
        for (const recipient of snapshot.players) {
          if (frame.targetId === undefined ? recipient.id !== playerId : recipient.id === frame.targetId) {
            sendServer(message, recipient.id);
          }
        }
        break;
      }
      case "set_state": {
        const state = { ...snapshot.state, ...frame.patch };
        if (!fitsStateLimit(state)) {
          sendServer({ type: "error", code: "STATE_TOO_LARGE", message: "The multiplayer room state exceeds 32 KB." }, playerId);
          break;
        }
        snapshot.state = state;
        sendServer({ type: "state_changed", state, patch: frame.patch });
        break;
      }
      case "set_player_state":
        snapshot.players = snapshot.players.map((entry) => entry.id === playerId
          ? { ...entry, state: { ...entry.state, ...frame.patch } } : entry);
        sendServer({ type: "players_changed", players: snapshot.players });
        break;
      case "lock":
        snapshot.locked = true;
        break;
      case "ping":
        sendServer({ type: "pong" }, playerId);
        break;
    }
  }

  function leave() { room.leave(); }

  room.attach({
    send(encoded) {
      const frame = JSON.parse(encoded) as MultiplayerClientFrame;
      if (hosted) clientFrame(selfId, frame);
      else if (roomId) post({ type: "client", roomId, playerId: selfId, frame });
    },
    close() {
      clearTimeout(timer);
      window.removeEventListener("pagehide", leave);
      if (hosted) {
        const remaining = hosted.players.filter(({ id }) => id !== selfId);
        if (remaining.length) {
          post({
            type: "handoff", hostId: selfId,
            snapshot: { ...hosted, players: remaining.map((entry, index) => ({ ...entry, isHost: index === 0 })) },
          });
        }
        hosted = undefined;
      } else if (roomId) {
        post({ type: "leave", roomId, playerId: selfId });
      }
      channel.close();
    },
  });

  window.addEventListener("pagehide", leave);
  channel.onmessage = ({ data }: MessageEvent<LocalMessage>) => {
    switch (data?.type) {
      case "discover":
        if (hosted?.isPublic && !hosted.locked && hosted.players.length < hosted.maxPlayers) {
          const { id, code, players, maxPlayers, metadata } = hosted;
          post({ type: "listing", requestId: data.requestId, listing: { id, code, playerCount: players.length, maxPlayers, metadata } });
        }
        break;
      case "join":
        if (hosted && (data.codeOrRoomId === hosted.id || data.codeOrRoomId.toUpperCase() === hosted.code)) {
          addPlayer(data.playerId);
        }
        break;
      case "leave":
        if (hosted && data.roomId === roomId && hosted.players.some(({ id }) => id === data.playerId)) {
          hosted.players = hosted.players.filter(({ id }) => id !== data.playerId);
          sendServer({ type: "players_changed", players: hosted.players });
        }
        break;
      case "client":
        if (hosted && data.roomId === roomId && isMultiplayerClientFrame(data.frame)) clientFrame(data.playerId, data.frame);
        break;
      case "server": {
        if ((data.targetId !== undefined && data.targetId !== selfId) || !isMultiplayerServerFrame(data.frame)) break;
        if (!roomId) {
          if (data.targetId !== selfId) break;
          if (data.frame.type === "welcome" && data.frame.selfId === selfId) {
            roomId = data.frame.roomId;
            hostId = data.frame.hostId;
            clearTimeout(timer);
          } else if (data.frame.type !== "error") {
            break;
          }
        } else if (data.roomId !== roomId || data.hostId !== hostId || data.frame.type === "welcome") {
          break;
        }
        room.receive(data.frame);
        break;
      }
      case "handoff": {
        if (!roomId || data.snapshot.id !== roomId || data.hostId !== hostId) break;
        const nextHost = data.snapshot.players[0];
        if (!nextHost) break;
        hostId = nextHost.id;
        if (hostId === selfId) hosted = data.snapshot;
        room.receive({ type: "players_changed", players: data.snapshot.players });
        room.receive({ type: "host_changed", hostId });
        break;
      }
    }
  };
  if ("create" in entry) {
    hosted = entry.create;
    roomId = hosted.id;
    hostId = selfId;
    hosted.players = [player(selfId, true)];
    welcome(hosted, selfId);
  } else {
    timer = setTimeout(() => room.fail(new JumbyError("ROOM_NOT_FOUND", "No local multiplayer room matched the code or ID.")), joinTimeoutMs);
    post({ type: "join", codeOrRoomId: entry.join, playerId: selfId });
  }
}
