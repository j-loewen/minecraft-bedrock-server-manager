# Minecraft Bedrock Server Manager

A Minecraft Bedrock Dedicated Server with a web UI, in one Docker container.

> Features: set-up, start/stop, live console with quick actions, settings, players (allowlist, permission levels, kick), worlds and backups, add-ons, own pictures on walls, building plans with a preview in the game, updates, scheduled restarts, activity log, connection check, users with permissions.

> [!NOTE]
> **Minecraft Bedrock Server Manager is built with AI.** Almost all of its code, tests and documentation were written by an AI coding assistant ([Claude Code](https://claude.com/claude-code)), directed by a human maintainer. Nothing here has been reviewed or audited by an independent professional, including the parts that handle logins, download and run the Minecraft server, and change or delete worlds.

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

**World options** (click a world) are game mode, difficulty, cheats, hardcore, the spawn point, game rules and experiments such as Beta APIs. Difficulty and cheats belong to each world: `server.properties` has those of the active one, and they change when you switch worlds. A new world always starts in survival (unless the settings force a game mode), on easy, with cheats off and the default game rules; an uploaded one keeps what it was set up with. The world in use takes over difficulty, cheats and game rules at once. Game rules that Minecraft only changes with cheats on are on the Cheats tab, below the switch. The other options are in the world's `level.dat`: changing them makes a backup first, and restarts the server if it uses the world.

Backups do not stop the server. By default one is made every day if someone has played, and the last 7 of each world stay. The app also makes a backup before it replaces, restores or deletes a world. All of them are on the same disk as the worlds: copy `data/backups` elsewhere to be safe from a broken disk.

## Add-ons

The Add-ons page has the behavior and resource packs on the server, for all worlds. It takes `.mcaddon`, `.mcpack` and `.zip` files, and can remember the web page of each pack, to look for updates there. The Add-ons tab in a world's options switches packs on for that world and sets their order; uploading there does both. Downloaded worlds and backups contain the list of packs a world uses, but not the packs themselves. Only install add-ons you trust.

## Features

The Features tab in a world's options has what the app itself can add to a world. Each feature has its own switch. Their menus in the game need a Minecraft server of version 1.26.70 or newer; the Updates page installs it.

### Picture frames

Your own images (PNG, JPEG) on the walls of a world. Switch it on, add images, and restart the server. In the game, craft a Picture Frame (8 sticks around a piece of paper), use it on a wall, and choose a picture and its size, up to 16 blocks. Tap a picture to change it, hit it to take it down. Pictures have no border, and transparent parts of a PNG stay transparent. Everyone who can build can do this; no experiments are needed.

- Players see the pictures only with the server's resource pack, which they are offered when they join.
- Pictures hang on walls only, not on floors or ceilings. Only the middle of a large one reacts to taps and hits.
- They stay when the wall behind them is removed, and `/kill @e` removes them too.
- The images are in the world's folder, so its backups, downloads and copies contain them. Images are made smaller (1024 pixels) and lose hidden data such as the place a photo was taken.
- Switching the feature off can remove the pictures that hang in the world for good. A backup is made first.

### Building plans

Like Litematica on Java, but for everyone who joins, without a mod: players see a build as a see-through preview and build it block by block. Switch it on, add `.mcstructure` files (from a structure block in Bedrock), `.litematic` files (from Litematica in Java) or `.schem` and `.schematic` files (from WorldEdit in Java), and restart the server. In the game, craft a Building Plan (paper and blue dye). Each plan is for one structure, and you control everything with the plan in your hand:

| Plan (colour of its name) | Use | Attack |
|---|---|---|
| New Plan | Choose a structure: a new one, or one that is already in the world (if you lost its plan) | |
| Not placed (green) | The structure appears where you look, or right in front of you | |
| Placed (orange) | Turn it, lock it in place, or remove it | Move it one block the way you look, also up and down |
| Locked (blue) | Progress, materials, hide it, choose who sees it (at first only you), unlock or remove it | Go through the layers, upwards or downwards depending on where you look |

Hold attack to repeat it. A plan never breaks blocks. In the inventory, the plan says where its structure is, which layer is shown and how much is built.

The list of materials shows how many blocks are still to be placed. Green: all are built. White: you have enough with you. Orange: you have some. Red: you have none.

Once it is locked, wrong blocks near you are marked in red, blocks that look the wrong way in orange. Nothing is ever placed for you.

- Players see previews only with the server's resource pack, which they are offered when they join. Every plan makes that download larger.
- The first time a block is needed, its texture is downloaded from [Mojang's examples](https://github.com/Mojang/bedrock-samples), so adding a plan needs an internet connection.
- Java blocks are translated to Bedrock. The few that Bedrock doesn't have are shown as plain blocks. Redstone from Java often works differently in Bedrock, even if every block is right.
- `.schematic` files are from before Java 1.13. They lose the colours of beds and banners, the kinds of heads, and what is in flower pots.
- Contents of chests, entities (such as item frames) and water inside of other blocks are not shown. Some shapes are simplified.
- A plan has at most 256 × 384 × 256 blocks. Of large ones, only the parts near players are shown.
- Tables of block names and shapes: [GeyserMC/mappings](https://github.com/GeyserMC/mappings) (MIT).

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
