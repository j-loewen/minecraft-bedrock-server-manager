# Minecraft Bedrock Server Manager

A Minecraft Bedrock Dedicated Server (BDS) with a web UI in one Docker container. Fastify + SQLite (Drizzle) API, React + Mantine SPA, npm workspaces `@bedrock/*`. The setup copies the sibling project `../magpie`; look there for proven patterns.

## Commands

```sh
npm install                       # .npmrc sets ignore-scripts; native modules use prebuilt binaries
npm run dev                       # API :3000 with the fake BDS + Vite :5173 (proxies /api)
npm test                          # server tests (vitest, in-memory DB, fake BDS)
npm run typecheck                 # all workspaces; run before calling work done
npm run build                     # web + server bundle (apps/server/dist)
npm run db:generate -w @bedrock/server -- --name <what-changed>
```

## Layout

```
apps/server/src/bedrock/   service.ts (state machine, child process, log), installer.ts (download, update),
                           properties.ts (server.properties), worlds.ts (worlds, backups), level-dat.ts (world options), addons.ts (packs), world-packs.ts (packs a world lists), pictures.ts (picture frames), updates.ts, log-parser.ts, network-check.ts
apps/server/src/           app.ts (wiring), config.ts (all env vars), routes/, services/, db/, live/ (SSE), lib/
apps/server/dev/           fake-bds.mjs (stands in for BDS), fake-archive.mjs, dev.mjs, server.properties (as shipped)
apps/server/pictures-pack/  fixed parts of the packs for picture frames, with the script that runs in Minecraft
apps/web/src/              pages/, components/, data.ts (queries), live.ts, locales/en.json (all UI text)
packages/shared/           zod schemas and types used by both sides (TS source, no build)
```

## Rules that aren't obvious from the code

- **Minecraft's files are the source of truth**, SQLite only holds the app's own things. Edit `server.properties` through `updateProperties` (keeps comments and unknown keys).
- **Every route checks access**: `requireUser` (status), `requirePermission(req, …)`, or `requireAdmin` (users). Add new routes to the table in `test/server.test.ts`. Permission ids are stored: never rename one.
- **Console lines go only to users with `console`**, also in the event stream. A stream keeps the rights it was opened with, so call `live.endUser` after changing them.
- **Anything sent to BDS is one line** (`commandSchema`); quote player names.
- **Settings**: types and groups are in `packages/shared/src/settings.ts`; explanations and defaults come from the file Mojang ships. A test fails when `dev/server.properties` has keys missing there. `LIVE_SETTINGS` (service.ts) are applied without a restart.
- **`stop` goes through `BedrockService`**, or the end of the process counts as a crash.
- **Changing world files goes through `WorldService.exclusive`** (one job at a time; users can't start or stop the server meanwhile). Files of the open world are only read through `withSavedFiles` and only changed in `whileStopped`, which undoes the change when the server can't start with it.
- **Difficulty and cheats belong to a world** (`WORLD_SETTINGS` in service.ts): `server.properties` has those of the active world, the setting `worldSettings` those of the others. `writeProperties` swaps them when `level-name` changes, so never write that file another way.
- **Backups are files, not rows**: `<world>.<UTC time>.<kind>.mcworld`. Never rename a kind. Write to `.partial-*` first, then rename.
- **Packs**: worlds name the exact version of a pack (`world_*_packs.json`), so replacing a pack updates those entries. Mojang's own packs (listed in `.installed.json`) are never shown or changed. Manifests are read with `parseLooseJson`. After changes to files the running server has read, call `bedrock.needsRestart()`.
- **Picture frames**: `pictures/` in a world's folder is the source, the packs `bsm_pictures` are generated from it by `PictureService.sync` (at once, or in `beforeStart` if the server uses the world). Never edit the packs. Names with `bsm_pictures:` and the ids of pictures are stored in worlds: never rename or reuse one. Packs get a new version with each change, or players keep the old one. Raise `GENERATOR` when generated files change.
- **`applyRelease` returns an undo**: everything it replaces must go through `putAway`.
- **Everything users change is recorded**: call `logActivity(req, action, params)` after it worked; services use `activity.record`. Each action in `ACTIVITY_ACTIONS` needs a text in `activity.actions`. Never rename one, and never put secrets in params.
- **`level.dat`**: `lib/nbt.ts` keeps everything it does not interpret as raw bytes; reading and writing must give the same bytes. Read it again after the server stopped, which writes it. Names of experiments come from the server program (`EXPERIMENTS`): only add ones found there, unknown names are ignored without an error.
- **Uploads are streams** (`application/octet-stream`): check access before reading the body.
- **BDS is only downloaded from minecraft.net**, also when the fallback list names the address.
- **Updates keep users' files** (`KEEP`, `MIXED`, `FOREIGN` in installer.ts).
- **CSRF**: mutating requests need `CSRF_HEADER`; web fetches go through `api.ts`.
- **All UI text goes through `t()`**; `locales.test.ts` fails on missing and unused keys. Errors users can see need a code in `ERROR_CODES`.
- **Don't add dependencies that need install scripts.** `better-sqlite3` is an alias for its prebuilt binaries.
- Debian image, not Alpine: BDS needs glibc, and loads libcurl at run time.

## Publishing

`.github/workflows/`: `ci.yml` (push to `main`: checks, then `ghcr.io/j-loewen/minecraft-bedrock-server-manager:dev` and `:sha-*`), `release.yml` (tag `v*.*.*`: checks, `:latest` and version tags, GitHub release). The repository is public: no private addresses, paths or data in commits.

## BDS facts (checked in 1.26.71.1)

- Transport is NetherNet: TCP `server-port` for joining, one shared UDP port (same number) for all players unless `server-udp-ports` is set, UDP 7551 for LAN discovery. Hence host networking.
- `allow-list` defaults to true: a fresh server lets nobody in.
- Online backup: `save hold`, `save query` ("Data saved. Files are now ready to be copied." + files with lengths), `save resume`.
- Each part of a pack's version is at most 65535; above that, the pack counts as version 1.0.0 and is ignored with only a warning in the content log (off by default).

## Environment

- Development happens on Windows; Docker runs on a separate Linux machine (no docker CLI here).
- TypeScript is strict with `noUncheckedIndexedAccess`; line endings are LF.
