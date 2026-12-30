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
