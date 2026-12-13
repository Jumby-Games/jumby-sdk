import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

const dist = (path) => readFileSync(new URL(`../packages/${path}`, import.meta.url));
const shellScript = `
import { isGameToShellMessage, isSdkCompatible } from "/protocol.js";
const iframe = document.querySelector("iframe");
const gameUrl = new URL(iframe.dataset.src);
const gameOrigin = gameUrl.origin;
const game = iframe.contentWindow;
const envelope = { channel: "jumby", protocolVersion: 1 };
const profile = { playerId: "per-game", displayName: "Pat", avatarUrl: null, email: "not exposed" };
const sessionId = "browser-session";
const capabilities = [
  "analytics.track", "ads.showCommercial", "ads.showRewarded", "player.login", "player.getProfile",
  "share.createUrl", "share.getParam", "leaderboards.submitScore", "leaderboards.getTopScores",
  "leaderboards.getPlayerRank", "save.get", "save.set", "save.getAll", "save.delete",
];
let signedIn = false;
const saves = new Map();
const send = (message) => game.postMessage({ ...envelope, ...message }, gameOrigin);
window.received = [];
window.control = (event, id = sessionId) => send({ type: "shell.lifecycle", sessionId: id, event });
window.addEventListener("message", ({ origin, source, data }) => {
  if (origin !== gameOrigin || source !== game || !isGameToShellMessage(data)) return;
  window.received.push(data);
  if (data.type === "sdk.initialize" && isSdkCompatible(data.sdkVersion) && data.gameId === "browser") {
    send({
      type: "shell.initialize.result", requestId: data.requestId, ok: true, capabilities,
      session: { sessionId, gameId: data.gameId, ...(signedIn ? { profile } : {}) },
    });
  }
  if (data.type !== "sdk.request" || data.sessionId !== sessionId || !capabilities.includes(data.method)) return;
  const { requestId, method, params } = data;
  let result = null;
  switch (method) {
    case "ads.showCommercial":
    case "ads.showRewarded":
      send({ type: "shell.request.progress", sessionId, requestId, method, stage: "started" });
      send({ type: "shell.request.progress", sessionId, requestId, method, stage: "started" });
      result = { completed: true };
      break;
    case "player.login":
      signedIn = true;
      result = { signedIn: true };
      break;
    case "player.getProfile":
      result = signedIn ? profile : null;
      break;
    case "share.createUrl": {
      const url = new URL(location.href);
      url.search = new URLSearchParams(params.params);
      result = { url: url.href };
      break;
    }
    case "share.getParam":
      result = { value: new URL(location.href).searchParams.get(params.name) };
      break;
    case "leaderboards.getTopScores":
      result = [{ rank: 1, score: 8, player: profile }];
      break;
    case "leaderboards.getPlayerRank":
      result = { rank: 1, score: 8, player: profile };
      break;
    case "save.get":
      result = saves.has(params.key) ? { found: true, ...saves.get(params.key) } : { found: false };
      break;
    case "save.set":
      saves.set(params.key, { schemaVersion: params.schemaVersion, value: params.value });
      break;
    case "save.delete":
      saves.delete(params.key);
      break;
    case "save.getAll":
      result = Object.fromEntries(saves);
      break;
  }
  send({ type: "shell.response", sessionId, requestId, method, ok: true, result });
});
window.ready = true;
iframe.src = gameUrl.href;
`;

async function server(handler) {
  const instance = createServer(handler);
  await new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve));
  return { instance, origin: `http://127.0.0.1:${instance.address().port}` };
}

function serve(response, content, type = "text/html") {
  response.writeHead(200, { "Content-Type": type });
  response.end(content);
}

let host;
let game;

test.beforeAll(async () => {
  const protocol = dist("protocol/dist/index.js");
  const esm = dist("game-sdk/dist/index.js");
  const global = dist("game-sdk/dist/jumby-sdk.global.js");
  const fflate = readFileSync(new URL("../packages/game-sdk/node_modules/fflate/esm/browser.js", import.meta.url));
  game = await server((request, response) => {
    const url = new URL(request.url, game.origin);
    if (url.pathname === "/protocol.js") return serve(response, protocol, "text/javascript");
    if (url.pathname === "/sdk.js") return serve(response, esm, "text/javascript");
    if (url.pathname === "/global.js") return serve(response, global, "text/javascript");
    if (url.pathname === "/fflate.js") return serve(response, fflate, "text/javascript");
    const isGlobal = url.searchParams.has("global");
    serve(response, `
      <input id="editable">
      ${isGlobal ? '<script src="/global.js"></script>' : '<script type="importmap">{"imports":{"@jumby/protocol":"/protocol.js","fflate":"/fflate.js"}}</script>'}
      <script type="module">
        const sdk = ${isGlobal ? "window.JumbySDK" : '(await import("/sdk.js")).jumby'};
        window.sdk = sdk;
        window.signals = [];
        for (const type of ["game.pause", "game.resume", "game.audioMute"]) sdk.on(type, (event) => signals.push(event));
        await sdk.initialize({ gameId: "browser", shellOrigin: ${JSON.stringify(host.origin)} });
        window.connected = true;
      </script>
    `);
  });
  host = await server((request, response) => {
    const url = new URL(request.url, host.origin);
    if (url.pathname === "/protocol.js") return serve(response, protocol, "text/javascript");
    const query = url.searchParams.has("global") ? "?global" : "";
    serve(response, `
      <iframe id="game" sandbox="allow-scripts allow-same-origin" data-src="${game.origin}/game${query}"></iframe>
      <script type="module">${shellScript}</script>
    `);
  });
});

test.afterAll(async () => {
  await Promise.all([host, game].filter(Boolean).map(({ instance }) =>
    new Promise((resolve) => instance.close(resolve))));
});

for (const format of ["ESM", "IIFE"]) {
  test(`${format}: cross-origin sandbox handshake, lifecycle, and feature round trips`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${host.origin}/?invite=friend${format === "IIFE" ? "&global" : ""}`);
    await expect.poll(() => page.frames().some((frame) => frame.url().startsWith(game.origin))).toBe(true);
    const frame = page.frames().find((frame) => frame.url().startsWith(game.origin));
    await frame.waitForFunction(() => window.connected);
    await frame.evaluate(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: location.origin, source: parent, data: {
        channel: "jumby", protocolVersion: 1, type: "shell.lifecycle", sessionId: "browser-session",
        event: { type: "game.pause" },
      } }));
      sdk.loadingStart();
      sdk.loadingProgress(0.5);
      sdk.loadingFinished();
      sdk.ready();
      sdk.start();
    });
    await page.evaluate(() => {
      control({ type: "game.pause" }, "wrong");
      control({ type: "game.pause" });
      control({ type: "game.pause" });
      control({ type: "game.audioMute", muted: true });
      control({ type: "game.audioMute", muted: false });
      control({ type: "game.resume" });
    });
    await expect.poll(() => frame.evaluate(() => signals)).toEqual([
      { type: "game.pause" }, { type: "game.audioMute", muted: true },
      { type: "game.audioMute", muted: false }, { type: "game.resume" },
    ]);
    const result = await frame.evaluate(async () => {
      const blocked = (type, options, target = document.body) =>
        !target.dispatchEvent(type === "wheel" ? new WheelEvent(type, options) : new KeyboardEvent(type, options));
      const cancelable = { cancelable: true, bubbles: true };
      const scroll = [
        blocked("keydown", { ...cancelable, key: " " }),
        blocked("keydown", { ...cancelable, key: "ArrowDown" }),
        blocked("wheel", cancelable),
        blocked("keydown", { ...cancelable, key: " " }, document.querySelector("input")),
      ];
      const starts = [];
      const commercial = await sdk.ads.showCommercial({ onStart: () => starts.push("commercial") });
      const rewarded = await sdk.ads.showRewarded({ placement: "bonus", onStart: () => starts.push("rewarded") });
      await sdk.analytics.levelStart(1);
      await sdk.analytics.levelComplete(1);
      await sdk.analytics.levelFail(2);
      await sdk.analytics.currencyChange("gold", 2);
      await sdk.analytics.itemUsed("shield");
      await sdk.save.set("score", 10);
      const values = await sdk.save.getAll();
      const saved = await sdk.save.get("score");
      await sdk.save.delete("score");
      return {
        scroll, starts, commercial, rewarded, values, saved, afterDelete: await sdk.save.getAll(),
        invite: await sdk.share.getParam("invite"), share: await sdk.share.createUrl({ invite: "new" }),
        submitted: await sdk.leaderboards.submitScore("level", 8, "weekly"),
        top: await sdk.leaderboards.getTopScores("level", { periodKey: "weekly", limit: 5 }),
        rank: await sdk.leaderboards.getPlayerRank("level", "weekly"), profile: await sdk.player.getProfile(),
        singleton: formatCheck(),
      };
      function formatCheck() { return !window.JumbySDK || (sdk === window.JumbySDK.jumby && typeof window.JumbySDK.Jumby === "function"); }
    });
    const rank = { rank: 1, score: 8, player: { playerId: "per-game", displayName: "Pat", avatarUrl: null } };
    expect(result).toEqual({
      scroll: [true, true, true, false], starts: ["commercial", "rewarded"],
      commercial: { completed: true }, rewarded: { completed: true }, values: { score: 10 }, saved: 10, afterDelete: {},
      invite: "friend", share: `${host.origin}/?invite=new`, submitted: true, top: [rank], rank, profile: null, singleton: true,
    });
    const received = await page.evaluate(() => window.received);
    expect(received.filter(({ type }) => type === "sdk.lifecycle").map(({ event }) => event)).toEqual([
      { type: "game.loadingStart" },
      { type: "game.loadingProgress", progress: 0.5 },
      { type: "game.loadingFinished" },
      { type: "game.ready" },
      { type: "game.start" },
    ]);
    expect(received.filter(({ method }) => method === "analytics.track").map(({ params }) => params.name))
      .toEqual(["level_start", "level_complete", "level_fail", "currency_change", "item_used"]);
    expect(received.find(({ method }) => method === "ads.showRewarded").params).toEqual({ placement: "bonus" });
    await Promise.all([
      frame.waitForNavigation(),
      frame.evaluate(() => { void sdk.player.login(); }),
    ]);
    await frame.waitForFunction(() => window.connected);
    expect(await frame.evaluate(() => sdk.player.getProfile())).toEqual(rank.player);
    expect(errors).toEqual([]);
  });
}
