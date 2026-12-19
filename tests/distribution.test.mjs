import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const sdkRoot = new URL("../packages/game-sdk/", import.meta.url);

test("ESM and CJS exports load both packages", () => {
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { strict as assert } from "node:assert";
    import { Jumby } from "@jumby/game-sdk";
    import { isSdkCompatible } from "@jumby/protocol";
    import { SDK_VERSION } from "@jumby/game-sdk";
    assert.equal(typeof Jumby, "function");
    assert.equal(isSdkCompatible(SDK_VERSION), true);
  `], { cwd: sdkRoot });

  const require = createRequire(new URL("package.json", sdkRoot));
  const { Jumby, SDK_VERSION } = require("@jumby/game-sdk");
  const { isSdkCompatible } = require("@jumby/protocol");
  assert.equal(typeof Jumby, "function");
  assert.equal(isSdkCompatible(SDK_VERSION), true);
});

test("the classic browser script exposes window.JumbySDK without imports", async () => {
  const { window } = new JSDOM("", { runScripts: "dangerously" });
  try {
    const script = window.document.createElement("script");
    script.textContent = await readFile(new URL("dist/jumby-sdk.global.js", sdkRoot), "utf8");
    window.document.head.append(script);
    const { Jumby, DEFAULT_SHELL_ORIGIN } = window.JumbySDK;
    assert.equal(window.JumbySDK.jumby, window.JumbySDK);
    assert.ok(window.JumbySDK instanceof Jumby);
    const sdk = new Jumby();
    assert.equal(typeof sdk.initialize, "function");
    assert.equal(typeof sdk.multiplayer.createRoom, "function");
    assert.equal(DEFAULT_SHELL_ORIGIN, "https://jumby.games");
    sdk.dispose();
  } finally {
    window.close();
  }
});
