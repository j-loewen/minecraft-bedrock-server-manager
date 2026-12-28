# Minecraft Bedrock Server Manager

A Minecraft Bedrock Dedicated Server with a web UI, in one Docker container.

> Features: set-up, start/stop, live console with quick actions, settings, players (allowlist, permission levels, kick), worlds and backups, add-ons, own pictures on walls, updates, scheduled restarts, activity log, connection check, users with permissions.

## Start

On a Linux Docker host (amd64), in this folder:

```sh
docker compose up -d --build
```

Open `http://<host>:8092`, create the first account (it becomes the admin), accept the Minecraft EULA and press **Install and start**.

### Without building it yourself

Each release is published as `ghcr.io/j-loewen/minecraft-bedrock-server-manager`, with `latest` as the newest one; `dev` is the current state of `main`. Put this in a `docker-compose.yml`:

```yaml
services:
  minecraft-bedrock-server-manager:
    image: ghcr.io/j-loewen/minecraft-bedrock-server-manager:latest
    container_name: minecraft-bedrock-server-manager
    restart: unless-stopped
    network_mode: host
    stop_grace_period: 60s
    volumes:
      - ./data:/data
    environment:
      TZ: America/Winnipeg
```

Start it with `docker compose up -d`. To update the web UI: `docker compose pull && docker compose up -d`. [.env.example](.env.example) lists more settings, which also go under `environment`.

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

**World options** (click a world) are difficulty, cheats, hardcore, the spawn point, game rules and experiments such as Beta APIs. Difficulty and cheats belong to each world: `server.properties` has those of the active one, and they change when you switch worlds. The world in use takes over difficulty, cheats and game rules at once. The other options are in the world's `level.dat`: changing them makes a backup first, and restarts the server if it uses the world.

Backups do not stop the server. By default one is made every day if someone has played, and the last 7 of each world stay. The app also makes a backup before it replaces, restores or deletes a world. All of them are on the same disk as the worlds: copy `data/backups` elsewhere to be safe from a broken disk.

## Add-ons

The Add-ons page has the behavior and resource packs on the server, for all worlds. It takes `.mcaddon`, `.mcpack` and `.zip` files, and can remember the web page of each pack, to look for updates there. The Add-ons tab in a world's options switches packs on for that world and sets their order; uploading there does both. Downloaded worlds and backups contain the list of packs a world uses, but not the packs themselves. Only install add-ons you trust.

## Pictures

The Pictures tab in a world's options puts your own images (PNG, JPEG) on the walls of that world. Switch it on, add images, and restart the server. In the game, craft a Picture Frame (8 sticks around a piece of paper), use it on a wall, and choose a picture and its size, up to 16 blocks. Tap a picture to change it, hit it to take it down. Pictures have no border, and transparent parts of a PNG stay transparent. Everyone who can build can do this; no experiments are needed.

- Players see the pictures only with the server's resource pack, which they are offered when they join.
- Pictures hang on walls only, not on floors or ceilings. Only the middle of a large one reacts to taps and hits.
- They stay when the wall behind them is removed, and `/kill @e` removes them too.
- The images are in the world's folder, so its backups, downloads and copies contain them. Images are made smaller (1024 pixels) and lose hidden data such as the place a photo was taken.
- Switching the feature off can remove the pictures that hang in the world for good. A backup is made first.

## Updates

Minecraft on phones, consoles and PCs updates itself and then can't join an older server. The Updates page installs new versions of the server by hand, or automatically at an hour of your choice when nobody is playing (off by default). The world is backed up first, and the old version is put back if the new one does not start. Older versions can be installed too.

## Scheduled restarts and activity

The dashboard has a schedule for restarts, for users who may start and stop the server. Players are warned in the chat 10, 5 and 1 minutes before, or the restart is skipped while someone plays. Times are in the container's time zone (`TZ` in `.env`).

Admins see on the Activity page who did what, including commands from the console.

## Development

`npm install`, then `npm run dev` and open http://localhost:5173. This uses a fake Minecraft server (`apps/server/dev/fake-bds.mjs`), so it works on any system. `npm test` and `npm run typecheck` must pass.

GitHub checks every push. A push to `main` publishes the `dev` image, a version tag (`git tag -a v0.1.0 -m "Minecraft Bedrock Server Manager 0.1.0" && git push origin v0.1.0`) publishes a release.

## License

Free software under the [GNU Affero General Public License v3.0](LICENSE.txt) or later. This covers Minecraft Bedrock Server Manager only: the Minecraft server is Mojang's, is downloaded from minecraft.net when you install it, and has its own [EULA](https://www.minecraft.net/eula). Not affiliated with Mojang or Microsoft.
