import {
  isMultiplayerCreateRoomOptions,
  isMultiplayerMatchOptions,
  type BridgeError,
  type BridgeOperations,
  type MultiplayerCreateRoomOptions,
  type MultiplayerMatchOptions,
  type MultiplayerRoomListing,
  type MultiplayerRoomTicket,
} from "@jumby/protocol";
import { JumbyError } from "./error";
import type { Jumby } from "./index";
import { connectLocalRoom, createLocalRoom, discoverRooms, type LocalDiscovery } from "./multiplayer-local";
import { RoomClient, type MultiplayerRoom } from "./multiplayer-room";
import { connectRoom } from "./multiplayer-socket";

export type { MultiplayerCreateRoomOptions, MultiplayerPlayer, MultiplayerRoomListing, MultiplayerState } from "@jumby/protocol";
export type { MultiplayerRoom } from "./multiplayer-room";

export interface MultiplayerQuickMatchOptions extends MultiplayerMatchOptions {
  mode?: string;
}

export interface Multiplayer {
  createRoom(options?: MultiplayerCreateRoomOptions): Promise<MultiplayerRoom | null>;
  joinRoom(codeOrRoomId: string): Promise<MultiplayerRoom | null>;
  quickMatch(options?: MultiplayerQuickMatchOptions): Promise<MultiplayerRoom | null>;
  listRooms(): Promise<MultiplayerRoomListing[]>;
}

type MultiplayerMethod = Extract<keyof BridgeOperations, `multiplayer.${string}`>;
type OptionalRequest = <M extends MultiplayerMethod>(
  method: M, params: BridgeOperations[NoInfer<M>]["params"],
) => Promise<BridgeOperations[M]["result"] | undefined>;

export function createMultiplayer(sdk: Jumby, optional: OptionalRequest, reportError: (error: BridgeError) => void) {
  const rooms = new Set<RoomClient>();
  const discoveries = new Set<LocalDiscovery>();
  let disposed = false;

  function newRoom(shareUrl: string | ((code: string) => string), connect: (room: RoomClient) => void): Promise<MultiplayerRoom> {
    const room = new RoomClient(shareUrl, () => rooms.delete(room), reportError);
    rooms.add(room);
    try {
      connect(room);
    } catch {
      room.fail(new JumbyError("ROOM_CONNECTION_FAILED", "Could not open the multiplayer room."));
    }
    return room.ready;
  }

  function openRemote(ticket: MultiplayerRoomTicket | undefined): Promise<MultiplayerRoom> | null {
    return disposed || !ticket ? null : newRoom(ticket.shareUrl, (room) => connectRoom(room, ticket));
  }

  function localGame(): string | undefined {
    return !disposed && sdk.mode === "standalone" && typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
      ? sdk.gameId : undefined;
  }

  function openLocal(gameId: string, entry: Parameters<typeof connectLocalRoom>[2]): Promise<MultiplayerRoom> {
    const url = new URL(window.location.href);
    return newRoom((code) => {
      url.searchParams.set("room", code);
      return url.href;
    }, (room) => connectLocalRoom(room, gameId, entry));
  }

  async function listLocal(gameId: string): Promise<MultiplayerRoomListing[]> {
    const discovery = discoverRooms(gameId);
    discoveries.add(discovery);
    try {
      return await discovery.result;
    } finally {
      discoveries.delete(discovery);
    }
  }

  const api: Multiplayer = {
    async createRoom(options = {}) {
      if (!isMultiplayerCreateRoomOptions(options)) throw new JumbyError("INVALID_MESSAGE", "Invalid multiplayer room options.");
      const gameId = localGame();
      if (gameId) return openLocal(gameId, { create: createLocalRoom(options) });
      const { maxPlayers, isPublic, metadata } = options;
      return openRemote(await optional("multiplayer.createRoom", { maxPlayers, isPublic, metadata }));
    },
    async joinRoom(codeOrRoomId) {
      if (typeof codeOrRoomId !== "string" || !codeOrRoomId.trim()) {
        throw new JumbyError("INVALID_MESSAGE", "A multiplayer room code or ID is required.");
      }
      const gameId = localGame();
      if (gameId) return openLocal(gameId, { join: codeOrRoomId.trim() });
      return openRemote(await optional("multiplayer.joinRoom", { codeOrRoomId }));
    },
    async quickMatch(options = {}) {
      if (!isMultiplayerMatchOptions(options)) throw new JumbyError("INVALID_MESSAGE", "Invalid multiplayer match options.");
      const { maxPlayers, metadata, mode } = options;
      if (mode !== undefined && typeof mode !== "string") throw new JumbyError("INVALID_MESSAGE", "Invalid multiplayer match mode.");
      const params = { maxPlayers, metadata: mode === undefined ? metadata : { mode, ...metadata } };
      const gameId = localGame();
      if (!gameId) return openRemote(await optional("multiplayer.quickMatch", params));
      for (const { id } of await listLocal(gameId)) {
        if (disposed) return null;
        try {
          return await openLocal(gameId, { join: id });
        } catch (error) {
          if (!(error instanceof JumbyError) || !["ROOM_FULL", "ROOM_LOCKED", "ROOM_NOT_FOUND"].includes(error.code)) throw error;
        }
      }
      return disposed ? null : openLocal(gameId, { create: createLocalRoom({ ...params, isPublic: true }) });
    },
    async listRooms() {
      const gameId = localGame();
      if (gameId) return listLocal(gameId);
      const result = await optional("multiplayer.listRooms", null);
      return result?.rooms.map((room) => "roomId" in room ? {
        id: room.roomId, code: room.code, maxPlayers: room.maxPlayers,
        playerCount: room.playerCount, metadata: room.metadata ?? {},
      } : room) ?? [];
    },
  };
  return {
    api,
    dispose() {
      disposed = true;
      for (const discovery of discoveries) discovery.cancel();
      for (const room of rooms) room.leave();
    },
  };
}
