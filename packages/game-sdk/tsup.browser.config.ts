import { defineConfig } from "tsup";

export default defineConfig({
  entry: { "jumby-sdk": "src/index.ts" },
  format: ["iife"],
  outExtension: () => ({ js: ".global.js" }),
  globalName: "JumbySDK",
  footer: { js: "JumbySDK = Object.assign(JumbySDK.jumby, JumbySDK);" },
  platform: "browser",
  target: "es2020",
  tsconfig: "../../tsconfig.base.json",
  minify: true,
  noExternal: ["@jumby/protocol", "fflate"],
});
