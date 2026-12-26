# Bedrock Manager

A Minecraft Bedrock Dedicated Server with a web UI, in one Docker container.

> Work in progress. So far: set-up, start/stop, live console, settings, players (allowlist, permission levels, kick), worlds and backups, connection check, users with permissions. To come: add-ons, updates, scheduled restarts.

## Start

On a Linux Docker host (amd64), in this folder:

```sh
docker compose up -d --build
```

Open `http://<host>:8092`, create the first account (it becomes the admin), accept the Minecraft EULA and press **Install and start**.

## Showing up on the LAN

The container uses the host's network (`network_mode: host`). Devices find servers with broadcasts, which do not reach containers with their own Docker network. This does not work with Docker Desktop on Windows or macOS.

If the host has a firewall, let through:

| Port | For |
|---|---|
| 8092/tcp | Web UI |
| 19132/tcp | Joining |
| 19132/udp | Game traffic |
| 7551/udp | LAN discovery |

A Phantom proxy is not needed: it was for the old protocol, which Minecraft replaced in version 1.26.50.

## Data

Everything is in `./data`: `server/` is the Minecraft server's folder with its worlds, `backups/` has the backups as `.mcworld` files (they also open in Minecraft on a phone or PC), `app.db` holds the web UI's users and settings.

## Worlds and backups

One server runs one world at a time; the Worlds page switches between any number of them. Worlds are uploaded and downloaded as `.mcworld` files; a `.zip` with a world's folder works too. To move a world from another server, zip its folder in `worlds/`.

Backups do not stop the server. By default one is made every day if someone has played, and the last 7 of each world stay. The app also makes a backup before it replaces, restores or deletes a world. All of them are on the same disk as the worlds: copy `data/backups` elsewhere to be safe from a broken disk.

## Development

`npm install`, then `npm run dev` and open http://localhost:5173. This uses a fake Minecraft server (`apps/server/dev/fake-bds.mjs`), so it works on any system. `npm test` and `npm run typecheck` must pass.
