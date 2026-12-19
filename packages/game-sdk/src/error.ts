import type { BridgeMethod } from "@jumby/protocol";

export type JumbyErrorCode =
  | "ALREADY_INITIALIZED"
  | "CALLBACK_FAILED"
  | "DISPOSED"
  | "GAME_MISMATCH"
  | "INCOMPATIBLE_GAME"
  | "INVALID_BOARD"
  | "INVALID_ECONOMY_AMOUNT"
  | "INVALID_ECONOMY_ID"
  | "INVALID_ECONOMY_STATE"
  | "INVALID_EVENT"
  | "INVALID_GAME_ID"
  | "INVALID_LEVEL_CHECKPOINT"
  | "INVALID_LEVEL_METRICS"
  | "INVALID_LEVEL_MODE"
  | "INVALID_LEVELS_CONFIG"
  | "INVALID_LEVELS_STATE"
  | "INVALID_LIFECYCLE"
  | "INVALID_LIMIT"
  | "INVALID_MESSAGE"
  | "INVALID_ORIGIN"
  | "INVALID_PERIOD"
  | "INVALID_REQUEST"
  | "INVALID_SAVE_KEY"
  | "INVALID_SAVE_VALUE"
  | "INVALID_SAVE_VERSION"
  | "INVALID_SCORE"
  | "INVALID_SHARE_PARAMS"
  | "INVALID_TICKET"
  | "INVALID_TIMEOUT"
  | "LEVEL_LOCKED"
  | "LOAD_TIMEOUT"
  | "MESSAGE_TOO_LARGE"
  | "MULTIPLAYER_UNAVAILABLE"
  | "NOT_FOUND"
  | "NOT_HOST"
  | "NOT_IMPLEMENTED"
  | "NOT_INITIALIZED"
  | "NOT_SUPPORTED"
  | "PAYLOAD_TOO_LARGE"
  | "PLAYTEST_COMMAND_FAILED"
  | "RATE_LIMITED"
  | "ROOM_CONNECTION_FAILED"
  | "ROOM_DISCONNECTED"
  | "ROOM_EXISTS"
  | "ROOM_FULL"
  | "ROOM_LEFT"
  | "ROOM_LOCKED"
  | "ROOM_NOT_FOUND"
  | "RUNTIME_UNAVAILABLE"
  | "SAVE_SCOPE_CHANGED"
  | "SAVE_TOO_LARGE"
  | "SEND_FAILED"
  | "SERVICE_ERROR"
  | "SIGN_IN_REQUIRED"
  | "STATE_TOO_LARGE"
  | "TIMEOUT"
  | "UNAUTHORIZED"
  | "UNAVAILABLE"
  | "UNKNOWN_LEVEL"
  | "UNSUPPORTED_CAPABILITY"
  | "WEBSOCKET_REQUIRED"
  | (string & {});

export interface JumbyDiagnostic {
  method: BridgeMethod;
  code: JumbyErrorCode;
  message: string;
  mode: "shell" | "standalone" | undefined;
}

export class JumbyError extends Error {
  constructor(readonly code: JumbyErrorCode, message: string) {
    super(message);
    this.name = "JumbyError";
  }

  static is(error: unknown, code?: JumbyErrorCode): error is JumbyError {
    return error instanceof JumbyError && (code === undefined || error.code === code);
  }
}

export function isJumbyError(error: unknown, code?: JumbyErrorCode): error is JumbyError {
  return JumbyError.is(error, code);
}
