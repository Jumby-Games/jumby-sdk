import { isMultiplayerRoomTicket, isMultiplayerServerFrame, type MultiplayerRoomTicket } from "@jumby/protocol";
import { JumbyError } from "./error";
import type { RoomClient } from "./multiplayer-room";

const reconnectWindow = 10_000;
const attemptTimeout = 2_500;
const pingInterval = 15_000;
const pongTimeout = 5_000;

export function connectRoom(
  room: RoomClient,
  ticket: MultiplayerRoomTicket,
  refreshTicket?: () => Promise<MultiplayerRoomTicket | undefined>,
): void {
  let currentTicket = ticket;
  let needsRefresh = false;
  let closed = false;
  let welcomed = false;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline = Date.now() + reconnectWindow;
  let delay = 250;

  function retire() {
    clearTimeout(timer);
    clearInterval(heartbeat);
    clearTimeout(pongTimer);
    pongTimer = undefined;
    const current = socket;
    socket = undefined;
    if (current) {
      current.onmessage = current.onclose = current.onerror = null;
      current.close();
    }
  }

  function lost(reason: string) {
    if (closed) return;
    retire();
    if (welcomed) {
      welcomed = false;
      needsRefresh = true;
      deadline = Date.now() + reconnectWindow;
      delay = 250;
      room.disconnected(reason);
    }
    if (closed) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      room.fail(new JumbyError("ROOM_CONNECTION_FAILED", "Could not connect to the multiplayer room."));
      return;
    }
    timer = setTimeout(connect, Math.min(delay, remaining));
    delay = Math.min(delay * 2, 2_000);
  }

  async function connect() {
    if (closed) return;
    if (needsRefresh && refreshTicket && Date.now() < deadline) {
      timer = setTimeout(() => lost("Room ticket refresh timed out."), deadline - Date.now());
      let refreshed: MultiplayerRoomTicket | undefined;
      try {
        refreshed = await refreshTicket();
      } catch (error) {
        if (closed) return;
        if (JumbyError.is(error) && ["ROOM_NOT_FOUND", "ROOM_FULL", "ROOM_LOCKED"].includes(error.code)) {
          room.fail(error);
          return;
        }
      }
      if (closed) return;
      clearTimeout(timer);
      if (!isMultiplayerRoomTicket(refreshed) || refreshed.roomId !== ticket.roomId ||
        refreshed.playerId !== ticket.playerId || refreshed.code !== ticket.code) {
        lost("Could not refresh the multiplayer room ticket.");
        return;
      }
      currentTicket = refreshed;
      needsRefresh = false;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      lost("Connection timed out.");
      return;
    }
    let current: WebSocket;
    try {
      const url = new URL(currentTicket.wsUrl);
      url.searchParams.set("token", currentTicket.token);
      current = new WebSocket(url.href);
    } catch {
      lost("Could not open the multiplayer WebSocket.");
      return;
    }
    socket = current;
    timer = setTimeout(() => lost("Room welcome timed out."), Math.min(attemptTimeout, remaining));
    current.onerror = () => { if (socket === current) lost("Multiplayer WebSocket error."); };
    current.onclose = ({ reason }) => { if (socket === current) lost(reason || "Multiplayer WebSocket closed."); };
    current.onmessage = ({ data }) => {
      if (socket !== current || typeof data !== "string") return;
      let frame: unknown;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (!isMultiplayerServerFrame(frame)) return;
      if (frame.type === "welcome") {
        if (welcomed || frame.roomId !== ticket.roomId || frame.selfId !== ticket.playerId || frame.code !== ticket.code) return;
        welcomed = true;
        clearTimeout(timer);
        heartbeat = setInterval(() => {
          try {
            current.send(JSON.stringify({ type: "ping" }));
            pongTimer = setTimeout(() => lost("Multiplayer heartbeat timed out."), pongTimeout);
          } catch {
            lost("Could not send a multiplayer heartbeat.");
          }
        }, pingInterval);
      } else if (!welcomed && frame.type === "error") {
        room.fail(new JumbyError(frame.code, frame.message));
        return;
      } else if (!welcomed) {
        return;
      } else if (frame.type === "pong") {
        clearTimeout(pongTimer);
        pongTimer = undefined;
      }
      room.receive(frame);
    };
  }

  room.attach({
    send(encoded) {
      try {
        if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error();
        socket.send(encoded);
      } catch {
        lost("Could not send a multiplayer frame.");
        throw new JumbyError("ROOM_DISCONNECTED", "The multiplayer room is not connected.");
      }
    },
    close() {
      closed = true;
      retire();
    },
  });
  if (typeof WebSocket === "undefined") {
    room.fail(new JumbyError("UNAVAILABLE", "This environment does not support WebSocket multiplayer."));
  } else {
    void connect();
  }
}
