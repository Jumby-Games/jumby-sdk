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
  "multiplayer.listRooms",
];
const playtestEnabled = new URL(location.href).searchParams.has("playtest");
const activeCapabilities = playtestEnabled ? [...capabilities, "playtest"] : capabilities;
let signedIn = false;
const saves = new Map();
const send = (message) => game.postMessage({ ...envelope, ...message }, gameOrigin);
window.received = [];
window.control = (event, id = sessionId) => send({ type: "shell.lifecycle", sessionId: id, event });
window.sendPlaytest = (commandId, command) => send({ type: "shell.playtest", commandId, sessionId, command });
window.addEventListener("message", ({ origin, source, data }) => {
  if (origin !== gameOrigin || source !== game || !isGameToShellMessage(data)) return;
  window.received.push(data);
  if (data.type === "sdk.initialize" && isSdkCompatible(data.sdkVersion) && data.gameId === "browser") {
    send({
      type: "shell.initialize.result", requestId: data.requestId, ok: true, capabilities: activeCapabilities,
      session: { sessionId, gameId: data.gameId, ...(signedIn ? { profile } : {}) },
    });
  }
  if (data.type !== "sdk.request" || data.sessionId !== sessionId || !activeCapabilities.includes(data.method)) return;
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
    case "multiplayer.listRooms":
      result = { rooms: [{ id: "room-id", code: "K7M4XP", playerCount: 1, maxPlayers: 2, metadata: {} }] };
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
    if (url.searchParams.has("scroll")) {
      return serve(response, `
        <style>
          html, body { margin: 0; }
          body { min-height: 2400px; }
          #archive { height: 140px; overflow: auto; }
          #archive-list { height: 900px; }
          #plain { height: 80px; }
        </style>
        <div id="archive"><div id="archive-list">Past ladders</div></div>
        <div id="plain">Canvas</div>
        <script type="importmap">{"imports":{"@jumby/protocol":"/protocol.js","fflate":"/fflate.js"}}</script>
        <script type="module">
          const sdk = (await import("/sdk.js")).jumby;
          window.sdk = sdk;
          await sdk.initialize({ gameId: "browser", shellOrigin: ${JSON.stringify(host.origin)} });
          window.connected = true;
        </script>
      `);
    }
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
    const query = url.searchParams.has("global") ? "?global" : url.searchParams.has("scroll") ? "?scroll" : "";
    const frameStyle = url.searchParams.has("scroll") ? "<style>html,body{margin:0}iframe{width:480px;height:280px;border:0}</style>" : "";
    serve(response, `
      ${frameStyle}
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
        rooms: await sdk.multiplayer.listRooms(),
        singleton: formatCheck(),
      };
      function formatCheck() { return !window.JumbySDK || (sdk === window.JumbySDK.jumby && typeof window.JumbySDK.Jumby === "function"); }
    });
    const rank = { rank: 1, score: 8, player: { playerId: "per-game", displayName: "Pat", avatarUrl: null } };
    expect(result).toEqual({
      scroll: [true, true, true, false], starts: ["commercial", "rewarded"],
      commercial: { completed: true }, rewarded: { completed: true }, values: { score: 10 }, saved: 10, afterDelete: {},
      invite: "friend", share: `${host.origin}/?invite=new`, submitted: true, top: [rank], rank, profile: null, singleton: true,
      rooms: [{ id: "room-id", code: "K7M4XP", playerCount: 1, maxPlayers: 2, metadata: {} }],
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

test("hosted iframe wheel scrolls an inner panel and still locks the page", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${host.origin}/?scroll`);
  await expect.poll(() => page.frames().some((frame) => frame.url().startsWith(game.origin))).toBe(true);
  const frame = page.frames().find((frame) => frame.url().startsWith(game.origin));
  await frame.waitForFunction(() => window.connected);

  const metrics = await frame.evaluate(() => {
    const panel = document.querySelector("#archive");
    return {
      pageCanScroll: document.documentElement.scrollHeight > window.innerHeight,
      panelCanScroll: panel.scrollHeight > panel.clientHeight,
      pageY: window.scrollY,
      panelY: panel.scrollTop,
    };
  });
  expect(metrics).toMatchObject({ pageCanScroll: true, panelCanScroll: true, pageY: 0, panelY: 0 });

  const cancelled = await frame.evaluate(() => {
    const blocked = (target, options) =>
      !target.dispatchEvent(new WheelEvent("wheel", { cancelable: true, bubbles: true, ...options }));
    const item = document.querySelector("#archive-list");
    return {
      panel: blocked(item, { deltaY: 80 }),
      page: blocked(document.querySelector("#plain"), { deltaY: 80 }),
      zoom: blocked(item, { deltaY: 80, ctrlKey: true }),
    };
  });
  expect(cancelled).toEqual({ panel: false, page: true, zoom: false });

  await frame.locator("#plain").hover();
  await page.mouse.wheel(0, 400);
  expect(await frame.evaluate(() => window.scrollY)).toBe(0);

  await frame.locator("#archive").hover();
  await page.mouse.wheel(0, 240);
  await expect.poll(() => frame.evaluate(() => document.querySelector("#archive").scrollTop)).toBeGreaterThan(0);
  expect(await frame.evaluate(() => window.scrollY)).toBe(0);

  await frame.evaluate(() => {
    const panel = document.querySelector("#archive");
    panel.scrollTop = panel.scrollHeight;
  });
  await frame.locator("#archive").hover();
  await page.mouse.wheel(0, 400);
  expect(await frame.evaluate(() => window.scrollY)).toBe(0);
  expect(errors).toEqual([]);
});

test("standalone multiplayer syncs two tabs and transfers the room when the host navigates away", async ({ page, context }) => {
  const guest = await context.newPage();
  await Promise.all([page, guest].map(async (tab) => {
    await tab.goto(`${game.origin}/game`);
    await tab.waitForFunction(() => window.connected);
  }));
  const invite = await page.evaluate(async () => {
    window.room = await sdk.multiplayer.createRoom({ maxPlayers: 2, isPublic: true });
    return { id: room.id, code: room.code, url: room.shareUrl, hostId: room.selfId };
  });
  await guest.goto(invite.url);
  await guest.waitForFunction(() => window.connected);
  const joined = await guest.evaluate(async () => {
    const code = await sdk.share.getParam("room");
    window.room = await sdk.multiplayer.joinRoom(code);
    window.incoming = [];
    room.onMessage((...message) => incoming.push(message));
    return { id: room.id, code: room.code, isHost: room.isHost };
  });
  expect(joined).toEqual({ id: invite.id, code: invite.code, isHost: false });
  await page.evaluate(() => {
    room.send("start", null);
    room.setState({ turn: 1 });
  });
  await expect.poll(() => guest.evaluate(() => ({ messages: incoming, state: room.state })))
    .toEqual({ messages: [["start", null, invite.hostId]], state: { turn: 1 } });
  await page.goto("about:blank");
  await expect.poll(() => guest.evaluate(() => ({ isHost: room.isHost, count: room.players.length, state: room.state })))
    .toEqual({ isHost: true, count: 1, state: { turn: 1 } });
});

test("cross-origin playtest bridge reports state and handles host commands", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${host.origin}/?playtest=1`);
  await expect.poll(() => page.frames().some((frame) => frame.url().startsWith(game.origin))).toBe(true);
  const frame = page.frames().find((frame) => frame.url().startsWith(game.origin));
  await frame.waitForFunction(() => window.connected);

  await frame.evaluate(() => {
    window.playtestEvents = [];
    sdk.levels.configure({
      levels: [
        { id: "lvl-1", name: "Tutorial" },
        { id: "lvl-2", name: "Canyon" },
        { id: "lvl-3", name: "Summit" },
      ],
    });
    sdk.playtest.register({
      onJumpToLevel: async (levelId) => {
        window.playtestEvents.push(["jump", levelId]);
        await sdk.levels.start(levelId);
      },
      onUnlockAll: () => {
        window.playtestEvents.push(["unlockAll"]);
      },
      onGrantCurrency: (grant) => {
        window.playtestEvents.push(["grant", grant.currency, grant.amount, grant.balance]);
      },
      onResetProgress: (scope) => {
        window.playtestEvents.push(["reset", scope]);
      },
    });
  });

  await expect.poll(() => page.evaluate(() =>
    window.received.filter(({ type }) => type === "sdk.playtest.state").at(-1)?.state.levels?.canJump)).toBe(true);

  await page.evaluate(() => {
    sendPlaytest("cmd-jump", { type: "playtest.jumpToLevel", levelId: "lvl-3" });
  });
  await expect.poll(() => page.evaluate(() =>
    window.received.find(({ type, commandId }) => type === "sdk.playtest.result" && commandId === "cmd-jump")))
    .toMatchObject({ ok: true, command: "playtest.jumpToLevel" });

  await page.evaluate(() => {
    sendPlaytest("cmd-unlock", { type: "playtest.unlockAll" });
    sendPlaytest("cmd-grant", { type: "playtest.grantCurrency", currency: "coins", amount: 500 });
  });
  await expect.poll(() => page.evaluate(() =>
    window.received.find(({ type, commandId }) => type === "sdk.playtest.result" && commandId === "cmd-grant")))
    .toMatchObject({ ok: true, state: { economy: { currencies: { coins: 500 } } } });

  await page.evaluate(() => {
    sendPlaytest("cmd-reset", { type: "playtest.resetProgress" });
  });
  await expect.poll(() => page.evaluate(() =>
    window.received.find(({ type, commandId }) => type === "sdk.playtest.result" && commandId === "cmd-reset")))
    .toMatchObject({ ok: true });

  expect(await frame.evaluate(() => window.playtestEvents)).toEqual([
    ["jump", "lvl-3"],
    ["unlockAll"],
    ["grant", "coins", 500, 500],
    ["reset", "all"],
  ]);
  expect(await frame.evaluate(() => sdk.levels.get("lvl-3"))).toMatchObject({ status: "locked", attempts: 0 });
  expect(await frame.evaluate(() => sdk.economy.getState())).toEqual({ currencies: {}, items: {}, upgrades: {} });
  expect(errors).toEqual([]);
});
