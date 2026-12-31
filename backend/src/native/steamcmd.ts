import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fetchJson } from "../http.js";
import { HttpError } from "../store.js";
import { extractTarGz, extractZip } from "./archive.js";
import { downloadTo } from "./download.js";
import { RUNTIME_DIR } from "./java.js";

/**
 * Download and cache SteamCMD once (Windows .zip or Linux .tar.gz) so Valheim
 * and Palworld dedicated servers can be installed and updated natively without Docker.
 */
export async function ensureSteamCmd(onProgress?: (pct: number) => void, log?: (line: string) => void): Promise<string> {
  const dir = path.join(RUNTIME_DIR, "steamcmd");
  const isWin = process.platform === "win32";
  const bin = path.join(dir, isWin ? "steamcmd.exe" : "steamcmd.sh");
  if (fs.existsSync(bin)) return bin;

  await fsp.mkdir(dir, { recursive: true });
  const url = isWin
    ? "https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip"
    : "https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz";
  const archive = path.join(dir, isWin ? "steamcmd.zip" : "steamcmd.tar.gz");
  log?.("[ZimaMC] Downloading SteamCMD (once)…");
  await downloadTo(url, archive, { onProgress });
  if (isWin) {
    await extractZip(archive, dir, false);
  } else {
    await extractTarGz(archive, dir);
    await fsp.chmod(bin, 0o755).catch(() => {});
  }
  await fsp.rm(archive, { force: true });
  if (!fs.existsSync(bin)) throw new HttpError(502, "download_failed");
  return bin;
}

/**
 * Install or update a Steam dedicated server anonymously into `installDir`.
 * Streams console lines and parses SteamCMD's progress percentage.
 */
export async function steamAppUpdate(
  appId: string,
  installDir: string,
  onProgress?: (pct: number) => void,
  log?: (line: string) => void,
) {
  const bin = await ensureSteamCmd((p) => onProgress?.(Math.round(p * 0.15)), log);
  await fsp.mkdir(installDir, { recursive: true });
  log?.(`[ZimaMC] Updating Steam app ${appId}…`);

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      bin,
      ["+force_install_dir", installDir, "+login", "anonymous", "+app_update", appId, "validate", "+quit"],
      { cwd: path.dirname(bin), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let buf = "";
    const handle = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const clean = line.trim();
        if (!clean) continue;
        log?.(clean);
        const m = clean.match(/progress:\s*(\d+(?:\.\d+)?)/i);
        if (m) onProgress?.(Math.min(99, Math.max(15, Math.round(15 + Number(m[1]) * 0.85))));
      }
    };
    child.stdout.on("data", handle);
    child.stderr.on("data", handle);
    child.on("error", reject);
    child.on("exit", (code) => {
      // SteamCMD sometimes returns 7 on first self-update pass; check if files exist or succeed on 0.
      if (code === 0) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new HttpError(502, "download_failed"));
      }
    });
  });
}

/**
 * Download and cache the latest TShock (Terraria) release for the current OS/arch.
 */
export async function ensureTShock(onProgress?: (pct: number) => void, log?: (line: string) => void): Promise<string> {
  const rel = await fetchJson<{ tag_name: string; assets: { name: string; browser_download_url: string }[] }>(
    "https://api.github.com/repos/Pryaxis/TShock/releases/latest",
  );
  const platformKey =
    process.platform === "win32"
      ? "win-x64"
      : process.platform === "darwin"
        ? "osx-x64"
        : os.arch() === "arm64"
          ? "linux-arm64"
          : "linux-x64";
  const asset = rel.assets.find((a) => a.name.toLowerCase().includes(platformKey) && a.name.endsWith(".zip"));
  if (!asset) throw new HttpError(502, "download_failed");

  const safeTag = rel.tag_name.replace(/[^A-Za-z0-9._+-]/g, "_");
  const dir = path.join(RUNTIME_DIR, "tshock", safeTag);
  const exe = path.join(dir, process.platform === "win32" ? "TShock.Server.exe" : "TShock.Server");
  if (fs.existsSync(exe)) return exe;

  await fsp.mkdir(dir, { recursive: true });
  const zip = path.join(dir, "tshock.zip");
  log?.(`[ZimaMC] Downloading Terraria TShock ${rel.tag_name}…`);
  await downloadTo(asset.browser_download_url, zip, { onProgress });
  await extractZip(zip, dir, false);
  await fsp.rm(zip, { force: true });
  if (process.platform !== "win32") await fsp.chmod(exe, 0o755).catch(() => {});
  if (!fs.existsSync(exe)) throw new HttpError(502, "download_failed");
  return exe;
}
