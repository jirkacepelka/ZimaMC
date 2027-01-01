## ZimaMC 1.0.0

**First Stable Release — Multi-Game Server Manager for ZimaOS, Docker & Windows**

- **Ultra-lightweight Rust backend for ZimaOS / Docker**: Single ~6 MB native binary in a ~15 MB Alpine image using ~6–10 MB RAM, with pre-gzipped in-RAM frontend serving (zero disk I/O for the UI) and priority over game containers (`cpu_shares: 2048`, `oom_score_adj: -200`).
- **7 Supported Games**: Minecraft Java (Paper, Folia, Vanilla, Fabric, Forge, **Pumpkin Rust**), **Minecraft Bedrock**, **Valheim**, **Vintage Story**, **Factorio**, **Palworld**, and **Terraria (TShock)**.
- **Unified Mods & Plugins**: Live browsers (Modrinth, Thunderstore, GitHub, Factorio Mod Portal) + direct HTTPS URL install and file upload.
- **Automation & Crossplay**: Optional **Auto-sleep & wake-on-connect**, configurable **Scheduled nightly restarts**, **1-click Bedrock Crossplay (GeyserMC + Floodgate)**, and **Smart Crash Analyzer**.
- **Files, Backups & Migration**: Full/incremental backups, 1-click **Download all (`.tar.gz`)**, and **Import existing server (`.zip` / `.tar.gz`)** in the New Server wizard.
- **Polished UI**: 4 themes (Zinc, Minecraft Classic, Rose & Stone, Noir & Orange), original ZimaMC grass-block logo, modern shadcn/ui alerts & collapsible panels, live Host/Servers RAM & CPU gauges, and English + Czech translations.

## ZimaMC 0.14.0

**Automation, Crossplay & Smart Diagnostics**
- **Auto-sleep & wake-on-connect (optional per server)**: Automatically stops empty Minecraft servers to free RAM, holds a tiny Rust TCP listener on the server port showing a "Sleeping" MOTD, and wakes the server as soon as a player connects.
- **Scheduled daily restarts (optional & configurable)**: Pick a restart hour (00:00–23:00) and optionally restart only when 0 players are online.
- **1-click Bedrock Crossplay (GeyserMC + Floodgate)**: Enable phone & console crossplay on Paper, Folia, and Fabric servers with a single click in Settings.
- **Smart Crash Analyzer**: Automatically inspects recent logs & exit codes when a server crashes and explains why (OutOfMemoryError / OOM, port conflict, Java version mismatch, missing mod dependency, mod conflict, permissions, EULA).

**New Games**
- Added **Minecraft Bedrock Dedicated Server** (`itzg/minecraft-bedrock-server`, UDP 19132) and **Vintage Story** (`devidian/vintagestory`, TCP/UDP 42420) with custom pixel-art banners.

**Performance, Reliability & UI Polish**
- **In-RAM pre-gzipped frontend**: Rust serves all UI assets directly from RAM (0 disk I/O even under heavy NAS disk load, ~3× smaller transfer).
- **Live container CPU % fix**: Accurate live CPU usage computed from fast `one_shot` Docker deltas.
- **Delete starting/stuck servers**: The Delete button is always enabled even while a server is starting or downloading, and unhealthy containers report `crashed` instead of hanging.
- **Modernized alerts & Expert panel**: Clean shadcn/ui tinted alerts and collapsible Expert settings card, original ZimaMC grass-block logo across all themes, and unified left-sidebar layout in Minecraft Classic.

## ZimaMC 0.13.0

**Rust Backend for ZimaOS / Docker (~15 MB image, ~10 MB RAM)**
- Rewrote the Docker/ZimaOS backend in **Rust** (`axum` + `bollard` + `tokio`), replacing the Node.js container runtime with a single ~6 MB native binary on Alpine Linux.
- 100% compatible with existing `zimamc.json`, passwords (`scrypt`), sessions, servers, Cloudflare DNS, Playit.gg tunnels, and UPnP.
- **ZimaMC always stays prioritized over game servers**: game containers use `CpuShares: 512` & `OomScoreAdj: 300`, while ZimaMC reserves RAM (`mem_reservation: 32m`) and gets `cpu_shares: 2048` so the UI stays responsive even under heavy host load.

**Live System Load Indicator & Faster Frontend**
- Added **Host RAM (%)**, **ZimaMC UI RAM (MB)**, and automatic high/critical load warnings in the sidebar and dashboard, plus a proper connecting indicator instead of a blank screen.
- Cut frontend CSS & font payload nearly in half and added immutable `Cache-Control` headers for `/assets/*`.

**Unified Mods & Plugins, Native Multi-Game, File Downloads & Server Import**
- **Native (no Docker) support** for **Valheim** (SteamCMD), **Palworld** (SteamCMD), and **Terraria (TShock)** alongside Minecraft Java and Pumpkin.
- **Unified Mods & Plugins**: every moddable server (Paper, Folia, Fabric, Forge, Pumpkin, Valheim, Terraria, Factorio) now supports **both** a live searchable browser (Modrinth, Thunderstore, GitHub, Factorio Mod Portal) **and** direct HTTPS URL / file upload.
- **Files → Download all (.tar.gz)**: download any folder or an entire server in one click.
- **New Server → Import existing server**: upload a `.zip` or `.tar.gz` archive in the wizard to migrate an existing world or server.
- Added sidebar **Request feature** & **Report bug** links with structured GitHub Issue templates.

## ZimaMC 0.12.0

**New ZimaOS Native Design & Multiple Themes**
- **ZimaOS Native (default)**: Sleek frosted-glass interface matching ZimaOS with automatic Light, Dark, and System color modes.
- **3 additional themes** in Settings → Appearance: **Minecraft Classic** (original blocky theme with grass strip), **Nordic Frost**, and **Obsidian Pro**.
- **Clearer dashboard hierarchy**: Custom SVG game icons, engine & Rust badges, optional server notes and color accent tags, plus search and game/status filters so anyone can tell servers apart at a glance.

**Rust Minecraft Server (Pumpkin)**
- Added **Pumpkin (`Pumpkin-MC/Pumpkin`)** as a first-class Minecraft server option — boots in milliseconds, uses ~100 MB RAM, and scales across all CPU cores without JVM GC pauses.
- Works both in **Docker (ZimaOS)** via `ghcr.io/pumpkin-mc/pumpkin:latest` and **natively on Windows/Linux** without Java.

**Multi-Game Support**
- Added one-click dedicated server support for **Valheim** (UDP port span, Crossplay, BepInEx mods, world & password setup), **Factorio**, **Palworld**, and **Terraria (TShock)** on Docker / ZimaOS.
- Automatic game-aware port allocation, UDP/TCP UPnP forwarding, tailored RAM presets, and contextual server tabs.

## ZimaMC 0.11.1

**Fixed (Windows)**
- A port held by another program (for example Docker Desktop still running servers of an older ZimaMC) is now found before the server starts, also when the program holds it only on IPv6. The server page says which port and what to do, instead of the server just stopping.
- When a brand-new world can't be finished (the server fails during its first start), ZimaMC removes the half-created world, so the next start doesn't fail with "Overworld settings missing". Existing worlds are never touched.

If you already have a server that fails with "Overworld settings missing": open its Files tab, delete the `world` folder and start it again.

Installed 0.11.0 apps update to this version by themselves.

## ZimaMC 0.11

**ZimaMC for Windows is now a regular app.** Download **`ZimaMC-Setup-0.11.0.exe`** below and run it. Docker and the terminal are no longer needed: ZimaMC downloads Java and the server software itself and runs your servers as normal programs. Windows may show a "protected your PC" message because the installer is not code-signed yet: choose **More info → Run anyway**.

**New on Windows**
- ZimaMC opens in its own window, with a Start menu and desktop shortcut.
- Closing the window keeps ZimaMC running in the tray next to the clock, so servers stay online. **Quit** in the tray menu saves and stops them.
- Starts with Windows (you can turn it off in the tray menu), so servers set to start automatically come back after a reboot.
- Updates itself: new versions download in the background and install with one click.
- Forgot the password? The tray menu can remove it.
- When Windows Firewall asks about Java the first time a server starts, allow it so players on other devices can join.

Coming from 0.9 or 0.10 with Docker Desktop: your servers are in the same place (`%APPDATA%\ZimaMC`) and the new app picks them up. Stop them in the old version first, then you can close Docker Desktop for good.

**Also new**
- You stay logged in after ZimaMC or the PC restarts (also on ZimaOS).
- Chunky continues pre-generating the world after a server restart, unless you paused it.

On ZimaOS nothing changes: servers keep running in Docker as before. Update by importing the new `docker-compose.yml` (your data stays).
