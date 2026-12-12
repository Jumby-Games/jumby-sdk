# Jumby SDK

The engine-agnostic browser SDK and shared player shell protocol for Jumby.

- [`@jumby/game-sdk`](packages/game-sdk): integrate a game with the Jumby player shell from TypeScript, JavaScript, or an exported WebGL build.
- [`@jumby/protocol`](packages/protocol): use the same TypeScript contracts and runtime validators in the game and in the player shell.

## Development

Use Node.js 24 LTS and the pnpm version listed in `package.json`:

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:dist
pnpm exec playwright install chromium
pnpm test:e2e
```

Both packages build ESM, CommonJS, and TypeScript declarations. The SDK also builds a standalone classic browser script at `packages/game-sdk/dist/jumby-sdk.global.js`.

[MIT licensed](LICENSE).
