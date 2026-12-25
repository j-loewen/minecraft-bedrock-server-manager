# Bedrock Manager

A Minecraft Bedrock Dedicated Server with a web UI, in one Docker container.

> Work in progress. So far: set-up, start/stop, live console, settings, players (allowlist, permission levels, kick), connection check, users with permissions. To come: worlds, backups, add-ons, updates.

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

Everything is in `./data`: `server/` is the Minecraft server's folder with its worlds, `app.db` holds the web UI's users and settings.

## Development

`npm install`, then `npm run dev` and open http://localhost:5173. This uses a fake Minecraft server (`apps/server/dev/fake-bds.mjs`), so it works on any system. `npm test` and `npm run typecheck` must pass.
