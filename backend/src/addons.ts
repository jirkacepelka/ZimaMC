import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chownForServer, ensureDir, listDir, remove, safeJoin, serverDir } from "./files.js";
import { fetchJson } from "./http.js";
import { extractZip } from "./native/archive.js";
import { downloadTo } from "./native/download.js";
import { HttpError, type ServerConfig, type ServerType } from "./store.js";

export interface AddonItem {
  id: string;
  title: string;
  author: string;
  description: string;
  iconUrl?: string;
  downloads?: number;
  version?: string;
  downloadUrl?: string;
  homepageUrl?: string;
  categories?: string[];
  fileName?: string;
}

export interface AddonSpec {
  dir: string;
  extensions: string[];
  sourceName: string;
  sourceUrl: string;
  kind: "plugins" | "mods";
}

export function addonSpec(type: ServerType): AddonSpec | null {
  switch (type) {
    case "PUMPKIN":
      return { dir: "plugins", extensions: [".wasm"], sourceName: "Pumpkin Market / GitHub", sourceUrl: "https://market.pumpkinmc.org", kind: "plugins" };
    case "VALHEIM":
      return { dir: path.join("config", "bepinex", "plugins"), extensions: [".dll", ".zip"], sourceName: "Thunderstore", sourceUrl: "https://thunderstore.io/c/valheim/", kind: "mods" };
    case "TERRARIA":
      return { dir: "ServerPlugins", extensions: [".dll", ".zip"], sourceName: "GitHub (TShock)", sourceUrl: "https://github.com/topics/tshock-plugin", kind: "plugins" };
    case "FACTORIO":
      return { dir: "mods", extensions: [".zip"], sourceName: "Factorio Mod Portal", sourceUrl: "https://mods.factorio.com", kind: "mods" };
    default:
      return null;
  }
}

export function addonsDir(s: ServerConfig) {
  const spec = addonSpec(s.type);
  if (!spec) throw new HttpError(400, "bad_request");
  return path.join(serverDir(s.id), spec.dir);
}

export async function listInstalledAddons(s: ServerConfig) {
  const spec = addonSpec(s.type);
  if (!spec) throw new HttpError(400, "bad_request");
  const dir = addonsDir(s);
  await ensureDir(dir);
  const entries = await listDir(dir, "");
  return entries.filter((e) => !e.dir || s.type === "VALHEIM").map((e) => ({
    name: e.name,
    dir: e.dir,
    size: e.size,
    modified: e.modified,
  }));
}

export async function removeInstalledAddon(s: ServerConfig, file: string) {
  const dir = addonsDir(s);
  await remove(dir, path.basename(file));
}

export async function installAddonFromUrl(s: ServerConfig, rawUrl: string, preferredName?: string) {
  const spec = addonSpec(s.type);
  if (!spec) throw new HttpError(400, "bad_request");
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new HttpError(400, "invalid_url");
  }
  if (parsed.protocol !== "https:") throw new HttpError(400, "invalid_url");

  const dir = addonsDir(s);
  await ensureDir(dir);

  // Valheim Thunderstore packages are .zip archives containing plugins/ or .dll files.
  if (s.type === "VALHEIM" && (parsed.pathname.endsWith(".zip") || parsed.hostname.includes("thunderstore.io"))) {
    const slug = (preferredName || parsed.pathname.split("/").filter(Boolean).slice(-2).join("-") || "valheim-mod").replace(/[^A-Za-z0-9._-]/g, "_");
    const tmpZip = path.join(os.tmpdir(), `zimamc-mod-${Date.now()}.zip`);
    try {
      await downloadTo(parsed.toString(), tmpZip);
      const targetDir = safeJoin(dir, slug.replace(/\.zip$/i, ""));
      await ensureDir(targetDir);
      await extractZip(tmpZip, targetDir, false);
      await chownForServer(targetDir);
      return path.basename(targetDir);
    } finally {
      await fsp.rm(tmpZip, { force: true });
    }
  }

  const guessed = path.basename(parsed.pathname) || `addon${spec.extensions[0]}`;
  let base = path.basename((preferredName || guessed).trim() || guessed).replace(/[^A-Za-z0-9._-]/g, "_");
  if (!spec.extensions.some((ext) => base.toLowerCase().endsWith(ext))) base += spec.extensions[0];
  const dest = safeJoin(dir, base);
  await downloadTo(parsed.toString(), dest);
  await chownForServer(dest);
  return base;
}

// ---- Live Mod/Plugin Browsers with in-memory caching ----

interface ThunderstorePkg {
  full_name: string;
  name: string;
  owner: string;
  package_url: string;
  categories?: string[];
  versions: {
    version_number: string;
    description: string;
    icon: string;
    download_url: string;
    downloads: number;
  }[];
}

let thunderstoreCache: { at: number; items: AddonItem[] } | undefined;

async function searchValheim(q: string): Promise<AddonItem[]> {
  if (!thunderstoreCache || Date.now() - thunderstoreCache.at > 30 * 60_000) {
    const raw = await fetchJson<ThunderstorePkg[]>("https://valheim.thunderstore.io/api/v1/package/");
    const items: AddonItem[] = [];
    for (const p of raw) {
      const v = p.versions?.[0];
      if (!v || p.name === "r2modman") continue;
      const totalDownloads = p.versions.reduce((a, b) => a + (b.downloads || 0), 0);
      items.push({
        id: p.full_name,
        title: p.name.replace(/_/g, " "),
        author: p.owner,
        description: v.description || "",
        iconUrl: v.icon,
        downloads: totalDownloads,
        version: v.version_number,
        downloadUrl: v.download_url,
        homepageUrl: p.package_url,
        categories: p.categories?.slice(0, 3),
        fileName: `${p.name}.zip`,
      });
    }
    items.sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0));
    thunderstoreCache = { at: Date.now(), items };
  }
  const needle = q.trim().toLowerCase();
  const list = needle
    ? thunderstoreCache.items.filter(
        (i) =>
          i.title.toLowerCase().includes(needle) ||
          i.description.toLowerCase().includes(needle) ||
          i.author.toLowerCase().includes(needle),
      )
    : thunderstoreCache.items;
  return list.slice(0, 24);
}

interface GhRepo {
  id: number;
  full_name: string;
  name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  owner: { login: string; avatar_url: string };
}

const ghCache = new Map<string, { at: number; items: AddonItem[] }>();

async function searchGitHubPlugins(cacheKey: string, query: string, ext: string): Promise<AddonItem[]> {
  const key = `${cacheKey}:${query.toLowerCase()}`;
  const hit = ghCache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.items;
  const r = await fetchJson<{ items: GhRepo[] }>(
    `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=18`,
  );
  const items: AddonItem[] = (r.items ?? []).map((repo) => ({
    id: repo.full_name,
    title: repo.name,
    author: repo.owner.login,
    description: repo.description || "",
    iconUrl: repo.owner.avatar_url,
    downloads: repo.stargazers_count,
    homepageUrl: repo.html_url,
    fileName: `${repo.name}${ext}`,
  }));
  ghCache.set(key, { at: Date.now(), items });
  return items;
}

/** Resolve the latest matching release asset (.wasm / .dll) from a GitHub repository. */
export async function resolveGitHubAsset(repoFullName: string, ext: string): Promise<{ url: string; fileName: string }> {
  const rel = await fetchJson<{ assets: { name: string; browser_download_url: string }[] }>(
    `https://api.github.com/repos/${repoFullName}/releases/latest`,
  );
  const asset = rel.assets?.find((a) => a.name.toLowerCase().endsWith(ext));
  if (!asset) throw new HttpError(404, "no_compatible_version", { version: ext });
  return { url: asset.browser_download_url, fileName: asset.name };
}

async function searchFactorio(q: string): Promise<AddonItem[]> {
  const r = await fetchJson<{
    results: {
      name: string;
      title: string;
      owner: string;
      summary: string;
      downloads_count: number;
      thumbnail?: string;
      latest_release?: { version: string; file_name: string };
    }[];
  }>("https://mods.factorio.com/api/mods?page_size=40&sort=top");
  const needle = q.trim().toLowerCase();
  return (r.results ?? [])
    .filter((m) => !needle || m.title.toLowerCase().includes(needle) || m.summary.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))
    .slice(0, 24)
    .map((m) => ({
      id: m.name,
      title: m.title,
      author: m.owner,
      description: m.summary || "",
      iconUrl: m.thumbnail ? `https://assets-mod.factorio.com${m.thumbnail}` : undefined,
      downloads: m.downloads_count,
      version: m.latest_release?.version,
      homepageUrl: `https://mods.factorio.com/mod/${encodeURIComponent(m.name)}`,
      fileName: m.latest_release?.file_name,
    }));
}

export async function searchAddons(s: ServerConfig, q: string): Promise<AddonItem[]> {
  switch (s.type) {
    case "VALHEIM":
      return searchValheim(q);
    case "PUMPKIN": {
      const term = q.trim() ? `${q.trim()} pumpkin minecraft plugin` : "pumpkin minecraft plugin";
      return searchGitHubPlugins("pumpkin", term, ".wasm");
    }
    case "TERRARIA": {
      const term = q.trim() ? `${q.trim()} tshock plugin` : "tshock plugin terraria";
      return searchGitHubPlugins("tshock", term, ".dll");
    }
    case "FACTORIO":
      return searchFactorio(q);
    default:
      return [];
  }
}
