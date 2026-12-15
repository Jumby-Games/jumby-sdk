import {
  PLAYTEST_CAPABILITY,
  type BridgeError,
  type PlaytestCommand,
  type PlaytestCommandMessage,
  type PlaytestResetScope,
  type PlaytestState,
} from "@jumby/protocol";
import type { createEconomy } from "./economy";
import { JumbyError } from "./error";
import type { Jumby } from "./index";
import type { createLevels } from "./levels";
import type { createSave } from "./save";

export interface PlaytestCurrencyGrant {
  currency: string;
  amount: number;
  balance: number;
}

export interface PlaytestHandlers {
  onJumpToLevel?: (levelId: string) => void | Promise<void>;
  onUnlockAll?: () => void | Promise<void>;
  onResetProgress?: (scope: PlaytestResetScope) => void | Promise<void>;
  onGrantCurrency?: (grant: PlaytestCurrencyGrant) => void | Promise<void>;
}

export interface Playtest {
  readonly active: boolean;
  register(handlers: PlaytestHandlers): () => void;
  onJumpToLevel(handler: (levelId: string) => void | Promise<void>): () => void;
  onUnlockAll(handler: () => void | Promise<void>): () => void;
  onResetProgress(handler: (scope: PlaytestResetScope) => void | Promise<void>): () => void;
  onGrantCurrency(handler: (grant: PlaytestCurrencyGrant) => void | Promise<void>): () => void;
  getState(): Promise<PlaytestState>;
  reportState(): Promise<void>;
}

export type PlaytestOutgoing =
  | { type: "sdk.playtest.state"; state: PlaytestState }
  | ({ type: "sdk.playtest.result"; commandId: string; command: PlaytestCommand["type"] } &
    ({ ok: true; state?: PlaytestState } | { ok: false; error: BridgeError }));

function toBridgeError(error: unknown): BridgeError {
  if (error instanceof JumbyError) return { code: error.code, message: error.message };
  const message = error instanceof Error && error.message.trim() ? error.message : "Playtest command failed.";
  return { code: "PLAYTEST_COMMAND_FAILED", message };
}

export function createPlaytest(
  sdk: Jumby,
  save: ReturnType<typeof createSave>,
  levels: ReturnType<typeof createLevels>["playtest"],
  economy: ReturnType<typeof createEconomy>["playtest"],
  send: (payload: PlaytestOutgoing) => void,
) {
  const jumpHandlers = new Set<(levelId: string) => void | Promise<void>>();
  const unlockAllHandlers = new Set<() => void | Promise<void>>();
  const resetProgressHandlers = new Set<(scope: PlaytestResetScope) => void | Promise<void>>();
  const grantCurrencyHandlers = new Set<(grant: PlaytestCurrencyGrant) => void | Promise<void>>();
  let syncScheduled = false;

  const isActive = () => sdk.hasCapability(PLAYTEST_CAPABILITY);

  async function buildState(tolerateErrors: boolean): Promise<PlaytestState> {
    let levelsSnapshot: PlaytestState["levels"];
    let economySnapshot: PlaytestState["economy"];

    if (levels.isActive() || jumpHandlers.size > 0) {
      try {
        levelsSnapshot = await levels.snapshot(jumpHandlers.size > 0);
      } catch (error) {
        if (!tolerateErrors) throw error;
      }
    }

    if (economy.isActive()) {
      try {
        economySnapshot = await economy.snapshot();
      } catch (error) {
        if (!tolerateErrors) throw error;
      }
    }

    return {
      ...(levelsSnapshot === undefined ? {} : { levels: levelsSnapshot }),
      ...(economySnapshot === undefined ? {} : { economy: economySnapshot }),
    };
  }

  async function reportState(): Promise<void> {
    if (!isActive() || !sdk.session) return;
    const state = await buildState(true);
    if (!isActive() || !sdk.session) return;
    send({ type: "sdk.playtest.state", state });
  }

  function notifyStateChanged(): void {
    if (!isActive() || !sdk.session || syncScheduled) return;
    syncScheduled = true;
    queueMicrotask(() => {
      syncScheduled = false;
      void reportState().catch(() => {});
    });
  }

  function addHandler<T>(set: Set<T>, handler: T, affectsSnapshot = false): () => void {
    set.add(handler);
    if (affectsSnapshot) notifyStateChanged();
    return () => {
      if (set.delete(handler) && affectsSnapshot) notifyStateChanged();
    };
  }

  async function handleCommand(message: PlaytestCommandMessage): Promise<void> {
    if (!isActive() || !sdk.session) return;
    const { commandId, command } = message;
    try {
      switch (command.type) {
        case "playtest.getState": {
          const state = await buildState(true);
          send({ type: "sdk.playtest.result", commandId, command: command.type, ok: true, state });
          return;
        }
        case "playtest.jumpToLevel": {
          if (jumpHandlers.size === 0) {
            throw new JumbyError("NOT_SUPPORTED", "The game has not registered a jump-to-level handler.");
          }
          levels.prepareJump(command.levelId);
          for (const handler of [...jumpHandlers]) await handler(command.levelId);
          break;
        }
        case "playtest.unlockAll": {
          levels.unlockAll();
          for (const handler of [...unlockAllHandlers]) await handler();
          break;
        }
        case "playtest.resetProgress": {
          const scope = command.scope ?? "all";
          if (scope === "all" || scope === "levels") {
            levels.reset();
            await save.api.delete("_jumby_levels");
          }
          if (scope === "all" || scope === "economy") {
            await save.api.delete("_jumby_economy");
          }
          if (scope === "all") {
            const entries = await save.api.getAll();
            for (const key of Object.keys(entries)) {
              await save.api.delete(key);
            }
          }
          for (const handler of [...resetProgressHandlers]) await handler(scope);
          break;
        }
        case "playtest.grantCurrency": {
          const balance = await economy.grantCurrency(command.currency, command.amount);
          const grant: PlaytestCurrencyGrant = { currency: command.currency, amount: command.amount, balance };
          for (const handler of [...grantCurrencyHandlers]) await handler(grant);
          break;
        }
      }
      const state = await buildState(true);
      send({ type: "sdk.playtest.result", commandId, command: command.type, ok: true, state });
      send({ type: "sdk.playtest.state", state });
    } catch (error) {
      send({ type: "sdk.playtest.result", commandId, command: command.type, ok: false, error: toBridgeError(error) });
    }
  }

  const api: Playtest = {
    get active() {
      return isActive();
    },
    register(handlers) {
      const cleanups: Array<() => void> = [];
      if (handlers.onJumpToLevel) cleanups.push(addHandler(jumpHandlers, handlers.onJumpToLevel, true));
      if (handlers.onUnlockAll) cleanups.push(addHandler(unlockAllHandlers, handlers.onUnlockAll));
      if (handlers.onResetProgress) cleanups.push(addHandler(resetProgressHandlers, handlers.onResetProgress));
      if (handlers.onGrantCurrency) cleanups.push(addHandler(grantCurrencyHandlers, handlers.onGrantCurrency));
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    },
    onJumpToLevel(handler) {
      return addHandler(jumpHandlers, handler, true);
    },
    onUnlockAll(handler) {
      return addHandler(unlockAllHandlers, handler);
    },
    onResetProgress(handler) {
      return addHandler(resetProgressHandlers, handler);
    },
    onGrantCurrency(handler) {
      return addHandler(grantCurrencyHandlers, handler);
    },
    async getState() {
      if (!sdk.session) throw new JumbyError("NOT_INITIALIZED", "Initialize the SDK before reading playtest state.");
      return buildState(false);
    },
    reportState,
  };

  return {
    api,
    notifyStateChanged,
    onConnected() {
      if (levels.isActive() || economy.isActive() || jumpHandlers.size > 0) {
        notifyStateChanged();
      }
    },
    handleCommand,
    dispose() {
      jumpHandlers.clear();
      unlockAllHandlers.clear();
      resetProgressHandlers.clear();
      grantCurrencyHandlers.clear();
      levels.reset();
      syncScheduled = false;
    },
  };
}
