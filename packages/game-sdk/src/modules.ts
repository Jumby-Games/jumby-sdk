import type { BridgeError, BridgeMethod, BridgeOperations, JsonValue, LeaderboardEntry, LeaderboardQuery, PlayerProfile } from "@jumby/protocol";
import { createEconomy } from "./economy";
import { JumbyError } from "./error";
import type { Jumby } from "./index";
import { createLevels } from "./levels";
import { createMultiplayer } from "./multiplayer";
import { createPlaytest, type PlaytestOutgoing } from "./playtest";
import { createSave } from "./save";

export interface CommercialOptions {
  onStart?: () => void;
}

export interface RewardedOptions extends CommercialOptions {
  placement?: string;
}

function profile({ playerId, displayName, avatarUrl }: PlayerProfile): PlayerProfile {
  return { playerId, displayName, avatarUrl };
}

function leaderboardEntry({ rank, score, player }: LeaderboardEntry): LeaderboardEntry {
  return { rank, score, player: profile(player) };
}

export function isUnavailable(error: unknown): boolean {
  return error instanceof JumbyError && (error.code === "TIMEOUT" || error.code === "SEND_FAILED" ||
    error.code === "UNAVAILABLE" || error.code === "UNSUPPORTED_CAPABILITY" || error.code === "NOT_IMPLEMENTED");
}

export function createModules(
  sdk: Jumby,
  reportError: (error: BridgeError) => void,
  sendPlaytest: (payload: PlaytestOutgoing) => void,
) {
  const saves = createSave(sdk);

  async function optional<M extends BridgeMethod>(
    method: M, params: BridgeOperations[NoInfer<M>]["params"], options?: { onStart?: () => void; timeoutMs?: number },
  ): Promise<BridgeOperations[M]["result"] | undefined> {
    if (!sdk.hasCapability(method)) return undefined;
    try {
      return await sdk.request(method, params, options);
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      return undefined;
    }
  }

  type Properties = Record<string, JsonValue>;
  const track = async (name: string, properties?: Properties): Promise<void> => {
    await optional("analytics.track", { name, properties });
  };
  const analytics = {
    track,
    levelStart: (level: string | number, properties?: Properties) => track("level_start", { ...properties, level }),
    levelComplete: (level: string | number, properties?: Properties) => track("level_complete", { ...properties, level }),
    levelFail: (level: string | number, properties?: Properties) => track("level_fail", { ...properties, level }),
    currencyChange: (currency: string, delta: number, properties?: Properties) => track("currency_change", { ...properties, currency, delta }),
    itemUsed: (itemId: string, properties?: Properties) => track("item_used", { ...properties, itemId }),
  };
  const ads = {
    isAvailable(kind?: "commercial" | "rewarded"): boolean {
      return (kind !== "rewarded" && sdk.hasCapability("ads.showCommercial")) ||
        (kind !== "commercial" && sdk.hasCapability("ads.showRewarded"));
    },
    async showCommercial({ onStart }: CommercialOptions = {}): Promise<{ completed: boolean }> {
      const result = await optional("ads.showCommercial", null, { onStart, timeoutMs: 120_000 });
      return { completed: result?.completed ?? false };
    },
    async showRewarded({ placement, onStart }: RewardedOptions = {}): Promise<{ completed: boolean }> {
      const result = await optional("ads.showRewarded", placement === undefined ? null : { placement }, { onStart, timeoutMs: 120_000 });
      return { completed: result?.completed ?? false };
    },
  };
  const player = {
    async login(): Promise<boolean> {
      if (sdk.session?.profile) return true;
      const result = await optional("player.login", null, { timeoutMs: 120_000 });
      if (result?.signedIn && typeof window !== "undefined") window.location.reload();
      return result?.signedIn ?? false;
    },
    async getProfile(): Promise<PlayerProfile | null> {
      const result = await optional("player.getProfile", null);
      const resolved = result === undefined ? sdk.session?.profile : result;
      return resolved ? profile(resolved) : null;
    },
  };
  const share = {
    async createUrl(params: Record<string, string> = {}): Promise<string | null> {
      const result = await optional("share.createUrl", { params });
      if (result) return result.url;
      if (sdk.mode !== "standalone" || typeof window === "undefined") return null;
      const url = new URL(window.location.href);
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
      return url.href;
    },
    async getParam(name: string): Promise<string | null> {
      const result = await optional("share.getParam", { name });
      if (result) return result.value;
      return sdk.mode === "standalone" && typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get(name) : null;
    },
  };
  const leaderboards = {
    async submitScore(leaderboardId: string, score: number, periodKey?: string): Promise<boolean> {
      return (await optional("leaderboards.submitScore", { leaderboardId, score, periodKey })) === null;
    },
    async getTopScores(leaderboardId: string, options: Omit<LeaderboardQuery, "leaderboardId"> & { limit?: number } = {}): Promise<LeaderboardEntry[]> {
      const result = await optional("leaderboards.getTopScores", { ...options, leaderboardId });
      return result?.map(leaderboardEntry) ?? [];
    },
    async getPlayerRank(leaderboardId: string, periodKey?: string): Promise<LeaderboardEntry | null> {
      const result = await optional("leaderboards.getPlayerRank", { leaderboardId, periodKey });
      return result ? leaderboardEntry(result) : null;
    },
  };
  const multiplayer = createMultiplayer(sdk, optional, reportError);
  let notifyPlaytest = () => {};
  const economy = createEconomy(saves, track, () => notifyPlaytest());
  const levels = createLevels(saves, track, (options) => ads.showRewarded(options), () => notifyPlaytest());
  const playtest = createPlaytest(sdk, saves, levels.playtest, economy.playtest, sendPlaytest);
  notifyPlaytest = playtest.notifyStateChanged;
  return {
    configureSave: saves.configure,
    save: saves.api,
    economy: economy.api,
    analytics,
    ads,
    player,
    share,
    levels: levels.api,
    leaderboards,
    multiplayer: multiplayer.api,
    playtest: playtest.api,
    onPlaytestConnected: playtest.onConnected,
    handlePlaytestCommand: playtest.handleCommand,
    dispose() {
      multiplayer.dispose();
      playtest.dispose();
    },
  };
}
