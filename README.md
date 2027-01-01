<p align="center">
  <img src="docs/hero.jpg" alt="ZimaMC — Self-hosted Game Server Manager" width="100%" />
</p>

<h1 align="center">
  <img src="docs/icon.png" alt="" width="34" align="absmiddle" /> ZimaMC
</h1>

<p align="center">
  <strong>Self-hosted game server manager for ZimaOS, Docker, and Windows — in a few clicks.</strong><br/>
  Powered by a <strong>~6 MB RAM Rust backend</strong> on Docker/ZimaOS and a clean modern UI.
</p>

<p align="center">
  <a href="https://github.com/jirkacepelka/ZimaMC/releases/latest">
    <img src="https://img.shields.io/github/v/release/jirkacepelka/ZimaMC?style=flat-square&color=16a34a" alt="Latest Release" />
  </a>
  <a href="https://github.com/jirkacepelka/ZimaMC/pkgs/container/zimamc">
    <img src="https://img.shields.io/badge/docker-ghcr.io%2Fjirkacepelka%2Fzimamc-blue?style=flat-square" alt="Docker Image" />
  </a>
  <img src="https://img.shields.io/badge/backend-Rust%20(~6%20MB%20RAM)-dea584?style=flat-square" alt="Rust Backend" />
  <img src="https://img.shields.io/badge/license-MIT-zinc?style=flat-square" alt="MIT License" />
</p>

---

## Supported Games

| Game | Engines / Variants | Platforms | Mods & Plugins |
| :--- | :--- | :--- | :--- |
| **Minecraft Java** | Paper, Folia, Vanilla, Fabric, Forge, **Pumpkin (Rust)** | ZimaOS / Docker + Windows Native | Modrinth browser, GitHub, URL & `.jar` / `.wasm` upload |
| **Minecraft Bedrock** | Official Bedrock Dedicated Server (`19132/udp`) | ZimaOS / Docker | Built-in + **1-click GeyserMC Crossplay** on Java servers |
| **Valheim** | Dedicated + Crossplay + BepInEx | ZimaOS / Docker + Windows Native | Thunderstore live browser, URL & `.zip` / `.dll` upload |
| **Vintage Story** | Dedicated (`42420/tcp+udp`) | ZimaOS / Docker | File manager & server import |
| **Factorio** | Headless (`34197/udp`) | ZimaOS / Docker | Factorio Mod Portal browser, URL & `.zip` upload |
| **Palworld** | Multithreaded Dedicated (`8211/udp`) | ZimaOS / Docker + Windows Native | File manager & server import |
| **Terraria** | TShock (`7777/tcp`) | ZimaOS / Docker + Windows Native | GitHub TShock browser, URL & `.dll` upload |

### Highlights
- **Ultra-lightweight Rust backend** (~15 MB Alpine Docker image, ~6–10 MB RAM, frontend pre-compressed in RAM with 0 disk I/O) — prioritized over game servers so the UI stays fast even under heavy load.
- **Auto-sleep & wake-on-connect**: Automatically sleeps empty Minecraft servers to free RAM and wakes them the moment a player connects.
- **Smart Crash Analyzer**: Reads recent logs on crash and explains the cause (OOM, port conflict, wrong Java, missing mod dependency) in plain language.
- **Let friends join**: Auto UPnP port forwarding, **Cloudflare DDNS** (A + SRV records), or **playit.gg** zero-router tunnel for CGNAT.
- **Backups, Files & Migration**: Incremental/full backups, scheduled nightly restarts, 1-click **Download all (`.tar.gz`)**, and **Import existing server** (`.zip` / `.tar.gz`) directly in the New Server wizard.
- **4 themes** (Zinc, Minecraft Classic, Rose & Stone, Noir & Orange) with Light/Dark/System mode and English + Czech UI.

---

## Install on Windows

No Docker, no Java, no terminal required:

1. Download **`ZimaMC-Setup-1.0.0.exe`** from the [**Latest Release**](https://github.com/jirkacepelka/ZimaMC/releases/latest) and run it.
   *(If Windows SmartScreen warns about an unsigned app, click **More info → Run anyway**.)*
2. Choose a password and create your first server — ZimaMC automatically downloads Java / SteamCMD / server files and runs in the system tray.

---

## Install on ZimaOS / Docker

1. In **ZimaOS**, open **App Store → `+` (Custom Install) → Import**.
2. Paste the YAML below and click **Install** — then open `http://<your-zimaos-ip>:8765`.

```yaml
name: zimamc
services:
  zimamc:
    image: ghcr.io/jirkacepelka/zimamc:latest
    container_name: zimamc
    restart: unless-stopped
    network_mode: host
    cpu_shares: 2048
    oom_score_adj: -200
    mem_reservation: 32m
    environment:
      PORT: "8765"
      DATA_DIR: /DATA/AppData/zimamc
      TZ: Europe/Prague
    volumes:
      - type: bind
        source: /var/run/docker.sock
        target: /var/run/docker.sock
      - type: bind
        source: /DATA
        target: /DATA
      - type: bind
        source: /media
        target: /media
        bind:
          propagation: rslave
```

> **Good to know:**
> - **Data & disks:** All settings and default servers live in `/DATA/AppData/zimamc`. Mounting `/DATA` and `/media` lets you store servers or backups on any drive connected to ZimaOS.
> - **Docker socket:** `/var/run/docker.sock` is required so ZimaMC can create and manage each game server as its own isolated container with memory/CPU limits.
> - **Forgot password?** Set `RESET_PASSWORD=true` in the container's environment variables, restart ZimaMC, set a new password, and remove the variable.
> - **Plain Docker Compose:** Save the YAML above as `docker-compose.yml` and run `docker compose up -d` (replace `/DATA` with your local path if not on ZimaOS).

---

## License

MIT. Minecraft is a trademark of Mojang Synergies AB. ZimaMC is an independent open-source project and is not affiliated with Mojang, Microsoft, or any game publisher.
