import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import * as tar from "tar";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyRequest } from "fastify";
import * as addons from "./addons.js";
import { Auth } from "./auth.js";
import { Backups, backupEntries } from "./backups.js";
import { IS_WINDOWS, VERSION } from "./config.js";
import { DockerManager } from "./docker.js";
import { extractTarGzSmart, extractZip, extractZipSmart } from "./native/archive.js";
import { downloadTo } from "./native/download.js";
import { NativeRuntime } from "./native/runtime.js";
import type { Runtime } from "./runtime.js";
import { Benchmarks, BYTES_PER_CHUNK, chunksPerSecond } from "./benchmark.js";
import * as content from "./content.js";
import * as files from "./files.js";
import * as modrinth from "./modrinth.js";
import { SERVER_TYPES, contentKind } from "./minecraft.js";
import { isValidSubdomain, listZones, tokenTemplateUrl, verifyToken } from "./network/cloudflare.js";
import { checkReachable, isCgnat, lanIp, publicIp } from "./network/ip.js";
import { Playit } from "./network/playit.js";
import { isMapped, openPort } from "./network/upnp.js";
import { Players, type PlayerList } from "./players.js";
import { defaultLimits, hostInfo } from "./resources.js";
import { Servers } from "./servers.js";
import { browse as browseFolders, freeBytes, listLocations, prepareBase, spaceOf } from "./storage.js";
import { HttpError, Store, type ExtraPort, type ServerType } from "./store.js";
import { listVersions } from "./versions.js";

function defaultRuntime(): Runtime {
  const kind = process.env.ZIMAMC_RUNTIME ?? (IS_WINDOWS ? "native" : "docker");
  return kind === "native" ? new NativeRuntime() : new DockerManager();
}

type IdParams = { Params: { id: string } };

export interface AppDeps {
  store?: Store;
  /** Where servers run; by default native on Windows, Docker elsewhere (ZIMAMC_RUNTIME overrides). */
  runtime?: Runtime;
  /** Older name of `runtime`, kept for tests. */
  docker?: Runtime;
  staticDir?: string;
}

export async function buildApp(deps: AppDeps = {}) {
  const store = deps.store ?? new Store();
  const runtime = deps.runtime ?? deps.docker ?? defaultRuntime();
  const auth = new Auth(store);
  const players = new Players(runtime);
  const playit = new Playit(store, runtime);
  const servers = new Servers(store, runtime, players, playit);
  const benchmarks = new Benchmarks(store);
  const backups = new Backups(store, runtime);

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "warn" }, bodyLimit: 5 * 1024 * 1024 });
  await app.register(cookie);
  await app.register(websocket);
  await app.register(multipart, { limits: { fileSize: 4 * 1024 * 1024 * 1024 } });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, params: err.params ?? {} });
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.code === "ENOENT") return reply.status(404).send({ error: "not_found", params: {} });
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: "bad_request", params: { message: e.message } });
    if (/connect ENOENT .*docker\.sock|ECONNREFUSED.*docker/i.test(e.message)) {
      return reply.status(503).send({ error: "docker_unavailable", params: {} });
    }
    app.log.error(err);
    return reply.status(500).send({ error: "internal", params: { message: e.message } });
  });

  // ---- Auth ----

  const PUBLIC = new Set(["/api/status", "/api/setup", "/api/login"]);
  app.addHook("preHandler", async (req) => {
    if (!req.url.startsWith("/api/")) return;
    const url = req.url.split("?")[0];
    if (PUBLIC.has(url)) return;
    if (!auth.isLoggedIn(req)) throw new HttpError(401, "not_logged_in");
  });

  app.get("/api/status", async (req) => ({
    version: VERSION,
    setUp: auth.isSetUp,
    loggedIn: auth.isLoggedIn(req),
    language: store.settings.language,
    theme: store.settings.theme ?? "zimaos",
    colorScheme: store.settings.colorScheme ?? "system",
  }));

  app.post<{ Body: { password: string; language?: string; limits?: { memoryMB: number; cpus: number } } }>(
    "/api/setup",
    async (req, reply) => {
      if (auth.isSetUp) throw new HttpError(409, "already_set_up");
      auth.setPassword(req.body?.password);
      if (req.body.language) store.settings.language = String(req.body.language).slice(0, 10);
      store.settings.limits = req.body.limits ?? defaultLimits(hostInfo(await runtime.info().catch(() => undefined)));
      store.save();
      auth.startSession(reply);
      return { ok: true };
    },
  );

  app.post<{ Body: { password: string } }>("/api/login", async (req, reply) => {
    auth.checkRateLimit(req.ip);
    if (!auth.verify(req.body?.password)) {
      auth.recordFailure(req.ip);
      throw new HttpError(401, "wrong_password");
    }
    auth.startSession(reply);
    return { ok: true };
  });

  app.post("/api/logout", async (req, reply) => {
    auth.endSession(req, reply);
    return { ok: true };
  });

  app.post<{ Body: { current: string; next: string } }>("/api/password", async (req, reply) => {
    if (!auth.verify(req.body?.current)) throw new HttpError(401, "wrong_password");
    auth.setPassword(req.body.next);
    auth.startSession(reply);
    return { ok: true };
  });

  // ---- System & settings ----

  let runtimeInfoCache: { at: number; info?: { MemTotal?: number; NCPU?: number } } | undefined;
  const cachedRuntimeInfo = async () => {
    if (runtimeInfoCache && Date.now() - runtimeInfoCache.at < 60_000) return runtimeInfoCache.info;
    const info = await runtime.info().catch(() => undefined);
    runtimeInfoCache = { at: Date.now(), info };
    return info;
  };

  app.get("/api/system", async () => {
    const info = await cachedRuntimeInfo();
    const host = hostInfo(info);
    const { auth: _a, cloudflare, playit: pl, ...settings } = store.settings;
    return {
      version: VERSION,
      docker: Boolean(info),
      runtime: runtime.kind,
      platform: process.platform,
      host,
      zimamcMemoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
      suggestedLimits: defaultLimits(host),
      settings: { ...settings, cloudflareConnected: Boolean(cloudflare), playitConnected: Boolean(pl) },
      usage: await servers.usage(),
    };
  });

  app.put<{
    Body: {
      language?: string;
      theme?: string;
      colorScheme?: string;
      showAdvanced?: boolean;
      limits?: { memoryMB: number; cpus: number };
      network?: { lanIp?: string; publicIp?: string; upnp?: boolean };
    };
  }>(
    "/api/settings",
    async (req) => {
      const b = req.body ?? {};
      const s = store.settings;
      if (b.language) s.language = String(b.language).slice(0, 10);
      if (b.theme && ["zimaos", "minecraft", "nordic", "obsidian"].includes(b.theme)) {
        s.theme = b.theme as typeof s.theme;
      }
      if (b.colorScheme && ["system", "light", "dark"].includes(b.colorScheme)) {
        s.colorScheme = b.colorScheme as typeof s.colorScheme;
      }
      if (b.showAdvanced !== undefined) s.showAdvanced = Boolean(b.showAdvanced);
      if (b.limits) {
        const memoryMB = Math.max(0, Math.round(Number(b.limits.memoryMB)));
        const cpus = Math.max(0, Number(b.limits.cpus));
        if (!Number.isFinite(memoryMB) || !Number.isFinite(cpus)) throw new HttpError(400, "bad_request");
        s.limits = { memoryMB, cpus };
        await servers.balanceCpu();
      }
      if (b.network) {
        const ipOk = (v?: string) => !v || /^\d{1,3}(\.\d{1,3}){3}$/.test(v);
        if (!ipOk(b.network.lanIp) || !ipOk(b.network.publicIp)) throw new HttpError(400, "invalid_ip");
        s.network = { ...s.network, ...b.network };
      }
      store.save();
      return { ok: true };
    },
  );

  app.get<{ Params: { type: string } }>("/api/versions/:type", async (req) => {
    const type = req.params.type.toUpperCase() as ServerType;
    if (!SERVER_TYPES.includes(type)) throw new HttpError(400, "invalid_type");
    try {
      return { versions: await listVersions(type) };
    } catch {
      throw new HttpError(502, "versions_unavailable");
    }
  });

  // ---- Servers ----

  app.get("/api/servers", async () => ({ servers: store.servers.map((s) => servers.view(s)) }));

  app.post<{ Body: Parameters<Servers["create"]>[0] }>("/api/servers", async (req) => {
    const { server, startError, pregenError } = await servers.create(req.body ?? ({} as never));
    const err = (e?: HttpError) => (e ? { error: e.code, params: e.params ?? {} } : undefined);
    return { server: servers.view(server), startError: err(startError), pregenError: err(pregenError) };
  });

  app.post<IdParams>("/api/servers/:id/import", async (req) => {
    const s = servers.get(req.params.id);
    if (await runtime.isRunning(s.id)) throw new HttpError(409, "server_running");
    const part = await req.file();
    if (!part) throw new HttpError(400, "bad_request");
    const lower = part.filename.toLowerCase();
    const isZip = lower.endsWith(".zip");
    const isTar = lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
    if (!isZip && !isTar) throw new HttpError(400, "invalid_archive");

    const tmp = path.join(os.tmpdir(), `zimamc-import-${s.id}-${Date.now()}${isZip ? ".zip" : ".tar.gz"}`);
    const dest = files.serverDir(s.id);
    await files.ensureDir(dest);
    try {
      await pipeline(part.file, fs.createWriteStream(tmp));
      if (isZip) await extractZipSmart(tmp, dest);
      else await extractTarGzSmart(tmp, dest);
      await files.chownForServer(dest);
    } finally {
      await fsp.rm(tmp, { force: true });
    }
    return { ok: true };
  });

  app.get<IdParams>("/api/servers/:id", async (req) => ({ server: servers.view(servers.get(req.params.id)) }));

  app.patch<IdParams & { Body: Record<string, unknown> }>("/api/servers/:id", async (req) => {
    const r = await servers.update(req.params.id, req.body ?? {});
    return { server: servers.view(r.server), restartNeeded: r.restartNeeded };
  });

  app.delete<IdParams & { Querystring: { deleteFiles?: string } }>("/api/servers/:id", async (req) => {
    await servers.remove(req.params.id, req.query.deleteFiles !== "false");
    return { ok: true };
  });

  for (const action of ["start", "stop", "restart"] as const) {
    app.post<IdParams>(`/api/servers/:id/${action}`, async (req) => {
      const id = req.params.id;
      if (action === "start") {
        await servers.checkCanStart(id);
        servers.markStarting(id);
      } else {
        servers.get(id);
      }
      // Starting can take minutes (image download); answer right away and let the UI poll.
      servers[action](id).catch((e) => app.log.error(e));
      return { ok: true };
    });
  }

  app.post<IdParams>("/api/servers/:id/update-image", async (req) => {
    const id = req.params.id;
    servers.get(id);
    if (!runtime.pullLatest) throw new HttpError(400, "bad_request");
    servers.markStarting(id);
    servers.updateImage(id).catch((e) => app.log.error(e));
    return { ok: true };
  });

  app.post<IdParams>("/api/servers/:id/kill", async (req) => {
    servers.get(req.params.id);
    await runtime.kill(req.params.id);
    return { ok: true };
  });

  app.post<IdParams & { Body: { command: string } }>("/api/servers/:id/command", async (req) => {
    servers.get(req.params.id);
    const cmd = String(req.body?.command ?? "").replace(/^\//, "").trim();
    if (!cmd) throw new HttpError(400, "empty_command");
    if (!(await runtime.isRunning(req.params.id))) throw new HttpError(409, "server_offline");
    const output = await runtime.rcon(req.params.id, cmd);
    servers.notePregenCommand(req.params.id, cmd);
    return { output };
  });

  // ---- Storage (disks) ----

  app.get("/api/storage", async () => {
    const inUse = [...store.servers.map((s) => s.storage), store.settings.backupsStorage].filter((x): x is string => Boolean(x));
    const locations = await listLocations(inUse);
    return {
      locations,
      backups: store.settings.backupsStorage ?? locations[0].path,
      backupsMove: servers.moves.get("backups") ?? null,
      // Only the data folder is visible: on ZimaOS the app needs /media and /DATA mounted to see other disks.
      mountHint: process.platform !== "win32" && locations.length === 1,
    };
  });

  app.post<{ Body: { path: string } }>("/api/storage/check", async (req) => {
    const base = await prepareBase(String(req.body?.path ?? ""));
    return { path: base, ...(await spaceOf(base)) };
  });

  app.get<{ Querystring: { path?: string } }>("/api/storage/browse", async (req) => browseFolders(req.query.path || undefined));

  app.post<IdParams & { Body: { storage: string } }>("/api/servers/:id/move", async (req) => servers.moveServer(req.params.id, String(req.body?.storage ?? "")));

  app.put<{ Body: { storage: string } }>("/api/storage/backups", async (req) => servers.moveBackups(String(req.body?.storage ?? "")));

  // ---- Chunky estimate: a silent benchmark runs in the background the first time ----

  /** Only benchmark places offered to the user, never an arbitrary path from a request. */
  const knownStorage = async (p?: string) => {
    const inUse = store.servers.map((s) => s.storage).filter((x): x is string => Boolean(x));
    const locations = await listLocations(inUse);
    return locations.find((l) => p && l.path === p)?.path ?? locations[0].path;
  };

  app.post<{ Body: { storage?: string } }>("/api/benchmark", async (req) => {
    benchmarks.start(await knownStorage(req.body?.storage));
    return { ok: true };
  });

  app.get<{ Querystring: { type?: string; cpus?: string; storage?: string } }>("/api/pregen/estimate", async (req) => {
    const storage = await knownStorage(req.query.storage);
    const r = benchmarks.results(storage);
    if (!r) return { ready: false };
    const host = hostInfo(await runtime.info().catch(() => undefined));
    const type = (["PAPER", "FOLIA", "FABRIC", "FORGE"].includes(String(req.query.type)) ? req.query.type : "PAPER") as ServerType;
    const cps = chunksPerSecond(type, Number(req.query.cpus) || 2, host.cpus, r.cpuScore);
    return { ready: true, chunksPerSecond: cps, bytesPerChunk: BYTES_PER_CHUNK, diskMBps: r.diskMBps, freeBytes: await freeBytes(storage) };
  });

  app.get<IdParams>("/api/servers/:id/pregen", async (req) => servers.pregenStatus(req.params.id));

  // Where each plugin or mod keeps its settings, and the commands plugins declare.
  app.get<IdParams>("/api/servers/:id/content", async (req) => ({ items: await content.inspectAll(servers.get(req.params.id)) }));

  app.get<IdParams>("/api/servers/:id/commands", async (req) => {
    const s = servers.get(req.params.id);
    const all = await content.inspectAll(s);
    const items = all.filter((i) => i.commands.length > 0);
    let live: content.LiveCommand[] | null = null;
    if (await runtime.isRunning(s.id)) {
      try {
        live = await content.liveCommands(s, (c) => runtime.rcon(s.id, c));
      } catch {
        live = null;
      }
    }
    // Add-ons ZimaMC has its own cheat sheet for.
    const known = all.some((i) => i.name.toLowerCase().replace(/[^a-z]/g, "") === "chunky") ? ["chunky"] : [];
    return { plugins: items.map((i) => ({ name: i.name, commands: i.commands })), live, known };
  });

  app.get<IdParams>("/api/servers/:id/console", { websocket: true }, async (socket, req) => {
    const id = (req.params as { id: string }).id;
    if (!store.server(id)) return socket.close(4404, "server_not_found");
    let stream: NodeJS.ReadableStream | undefined;
    const attach = async () => {
      try {
        stream = await runtime.logs(id, 300);
        stream.on("data", (c: Buffer) => socket.readyState === 1 && socket.send(c.toString("utf8")));
        stream.on("end", () => setTimeout(() => socket.readyState === 1 && attach(), 2000));
      } catch {
        // Container doesn't exist yet (server never started): try again shortly.
        setTimeout(() => socket.readyState === 1 && attach(), 2000);
      }
    };
    await attach();
    socket.on("close", () => (stream as unknown as { destroy?: () => void })?.destroy?.());
  });

  // ---- Plugins & mods (Modrinth) ----

  app.get<IdParams>("/api/servers/:id/projects", async (req) => {
    const s = servers.get(req.params.id);
    return { installed: s.projects, manual: await modrinth.manualJars(s) };
  });

  app.get<IdParams & { Querystring: { q?: string; offset?: string; category?: string } }>("/api/servers/:id/projects/search", async (req) => {
    const s = servers.get(req.params.id);
    return modrinth.search(s, String(req.query.q ?? "").slice(0, 100), Number(req.query.offset ?? 0) || 0, req.query.category || undefined);
  });

  app.get<IdParams>("/api/servers/:id/projects/categories", async (req) => ({
    categories: await modrinth.categories(servers.get(req.params.id)),
  }));

  app.get<{ Params: { id: string; pid: string } }>("/api/servers/:id/projects/:pid/details", async (req) =>
    modrinth.details(servers.get(req.params.id), req.params.pid),
  );

  const saveInstalled = (id: string, installed: Awaited<ReturnType<typeof modrinth.install>>) =>
    store.updateServer(id, (x) => {
      for (const p of installed) {
        x.projects = x.projects.filter((q) => q.projectId !== p.projectId);
        x.projects.push(p);
      }
    });

  app.post<IdParams & { Body: { projectId: string } }>("/api/servers/:id/projects", async (req) => {
    const s = servers.get(req.params.id);
    const installed = await modrinth.install(s, String(req.body?.projectId ?? ""));
    saveInstalled(s.id, installed);
    await servers.syncServicePorts(s.id).catch(() => false);
    return { installed, restartNeeded: await runtime.isRunning(s.id) };
  });

  app.delete<{ Params: { id: string; pid: string } }>("/api/servers/:id/projects/:pid", async (req) => {
    const s = servers.get(req.params.id);
    await modrinth.uninstall(s, req.params.pid);
    store.updateServer(s.id, (x) => (x.projects = x.projects.filter((p) => p.projectId !== req.params.pid)));
    await servers.syncServicePorts(s.id).catch(() => false);
    return { ok: true, restartNeeded: await runtime.isRunning(s.id) };
  });

  app.put<IdParams & { Body: { ports: Partial<ExtraPort>[] } }>("/api/servers/:id/ports", async (req) =>
    servers.setManualPorts(req.params.id, req.body?.ports ?? []),
  );

  app.delete<IdParams & { Querystring: { file: string } }>("/api/servers/:id/projects-manual", async (req) => {
    const s = servers.get(req.params.id);
    const kind = contentKind(s.type);
    if (!kind) throw new HttpError(400, "no_plugins_for_vanilla");
    await files.remove(path.join(files.serverDir(s.id), kind.dir), path.basename(String(req.query.file)));
    return { ok: true };
  });

  app.get<IdParams>("/api/servers/:id/projects/updates", async (req) => ({
    updates: await modrinth.checkUpdates(servers.get(req.params.id)),
  }));

  app.post<IdParams>("/api/servers/:id/projects/update-all", async (req) => {
    const s = servers.get(req.params.id);
    const updates = await modrinth.checkUpdates(s);
    for (const u of updates) saveInstalled(s.id, await modrinth.install(servers.get(s.id), u.projectId));
    return { updated: updates.length, restartNeeded: updates.length > 0 && (await runtime.isRunning(s.id)) };
  });

  app.post<IdParams & { Body: { url: string; fileName?: string } }>("/api/servers/:id/projects/url", async (req) => {
    const s = servers.get(req.params.id);
    const kind = contentKind(s.type);
    if (!kind) throw new HttpError(400, "no_plugins_for_vanilla");
    let parsed: URL;
    try {
      parsed = new URL(String(req.body?.url ?? "").trim());
    } catch {
      throw new HttpError(400, "invalid_url");
    }
    if (parsed.protocol !== "https:") throw new HttpError(400, "invalid_url");
    const dir = path.join(files.serverDir(s.id), kind.dir);
    await files.ensureDir(dir);
    const guessed = path.basename(parsed.pathname) || "plugin.jar";
    const base = path.basename(String(req.body?.fileName ?? guessed).trim() || guessed).replace(/[^A-Za-z0-9._-]/g, "_");
    const fileName = base.toLowerCase().endsWith(".jar") ? base : `${base}.jar`;
    const dest = files.safeJoin(dir, fileName);
    await downloadTo(parsed.toString(), dest);
    await files.chownForServer(dest);
    await servers.syncServicePorts(s.id).catch(() => false);
    return { fileName, restartNeeded: await runtime.isRunning(s.id) };
  });

  app.post<IdParams>("/api/servers/:id/projects/upload", async (req) => {
    const s = servers.get(req.params.id);
    const kind = contentKind(s.type);
    if (!kind) throw new HttpError(400, "no_plugins_for_vanilla");
    const dir = path.join(files.serverDir(s.id), kind.dir);
    await files.ensureDir(dir);
    let count = 0;
    for await (const part of req.files()) {
      const base = path.basename(part.filename);
      if (!base.toLowerCase().endsWith(".jar")) throw new HttpError(400, "invalid_addon_file");
      const dest = files.safeJoin(dir, base);
      await pipeline(part.file, fs.createWriteStream(dest));
      await files.chownForServer(dest);
      count++;
    }
    await servers.syncServicePorts(s.id).catch(() => false);
    return { uploaded: count, restartNeeded: await runtime.isRunning(s.id) };
  });

  // ---- Unified game addons (Pumpkin, Valheim, Terraria TShock, Factorio) ----

  app.get<IdParams>("/api/servers/:id/addons", async (req) => {
    const s = servers.get(req.params.id);
    const spec = addons.addonSpec(s.type);
    if (!spec) throw new HttpError(400, "bad_request");
    return { spec, installed: await addons.listInstalledAddons(s) };
  });

  app.get<IdParams & { Querystring: { q?: string } }>("/api/servers/:id/addons/search", async (req) => {
    const s = servers.get(req.params.id);
    if (!addons.addonSpec(s.type)) throw new HttpError(400, "bad_request");
    return { items: await addons.searchAddons(s, String(req.query.q ?? "").slice(0, 100)) };
  });

  app.post<IdParams & { Body: { url?: string; repo?: string; fileName?: string } }>("/api/servers/:id/addons/install", async (req) => {
    const s = servers.get(req.params.id);
    const spec = addons.addonSpec(s.type);
    if (!spec) throw new HttpError(400, "bad_request");
    let url = String(req.body?.url ?? "").trim();
    let fileName = req.body?.fileName ? String(req.body.fileName).trim() : undefined;
    if (!url && req.body?.repo) {
      const resolved = await addons.resolveGitHubAsset(String(req.body.repo).trim(), spec.extensions[0]);
      url = resolved.url;
      fileName = fileName || resolved.fileName;
    }
    if (!url) throw new HttpError(400, "invalid_url");
    const installed = await addons.installAddonFromUrl(s, url, fileName);
    return { fileName: installed, restartNeeded: await runtime.isRunning(s.id) };
  });

  app.post<IdParams>("/api/servers/:id/addons/upload", async (req) => {
    const s = servers.get(req.params.id);
    const spec = addons.addonSpec(s.type);
    if (!spec) throw new HttpError(400, "bad_request");
    const dir = addons.addonsDir(s);
    await files.ensureDir(dir);
    let count = 0;
    for await (const part of req.files()) {
      const base = path.basename(part.filename);
      if (!spec.extensions.some((ext) => base.toLowerCase().endsWith(ext))) {
        throw new HttpError(400, "invalid_addon_file");
      }
      if (s.type === "VALHEIM" && base.toLowerCase().endsWith(".zip")) {
        const tmp = path.join(os.tmpdir(), `zimamc-upload-${Date.now()}-${count}.zip`);
        try {
          await pipeline(part.file, fs.createWriteStream(tmp));
          const targetDir = files.safeJoin(dir, base.replace(/\.zip$/i, "").replace(/[^A-Za-z0-9._-]/g, "_"));
          await files.ensureDir(targetDir);
          await extractZip(tmp, targetDir, false);
          await files.chownForServer(targetDir);
        } finally {
          await fsp.rm(tmp, { force: true });
        }
      } else {
        const dest = files.safeJoin(dir, base);
        await pipeline(part.file, fs.createWriteStream(dest));
        await files.chownForServer(dest);
      }
      count++;
    }
    return { uploaded: count, restartNeeded: await runtime.isRunning(s.id) };
  });

  app.delete<IdParams & { Querystring: { file: string } }>("/api/servers/:id/addons", async (req) => {
    const s = servers.get(req.params.id);
    await addons.removeInstalledAddon(s, String(req.query.file ?? ""));
    return { ok: true, restartNeeded: await runtime.isRunning(s.id) };
  });

  // ---- Pumpkin (Rust) WASM plugins ----

  const pumpkinPluginsDir = (id: string) => {
    const s = servers.get(id);
    if (s.type !== "PUMPKIN") throw new HttpError(400, "bad_request");
    return path.join(files.serverDir(s.id), "plugins");
  };

  app.get<IdParams>("/api/servers/:id/pumpkin-plugins", async (req) => {
    const dir = pumpkinPluginsDir(req.params.id);
    await files.ensureDir(dir);
    const entries = await files.listDir(dir, "");
    return {
      plugins: entries
        .filter((e) => !e.dir && e.name.toLowerCase().endsWith(".wasm"))
        .map((e) => ({ name: e.name, size: e.size, modified: e.modified })),
    };
  });

  app.post<IdParams>("/api/servers/:id/pumpkin-plugins/upload", async (req) => {
    const dir = pumpkinPluginsDir(req.params.id);
    await files.ensureDir(dir);
    let count = 0;
    for await (const part of req.files()) {
      const base = path.basename(part.filename);
      if (!base.toLowerCase().endsWith(".wasm")) throw new HttpError(400, "invalid_wasm_plugin");
      const dest = files.safeJoin(dir, base);
      await pipeline(part.file, fs.createWriteStream(dest));
      await files.chownForServer(dest);
      count++;
    }
    return { uploaded: count, restartNeeded: await runtime.isRunning(req.params.id) };
  });

  app.post<IdParams & { Body: { url: string; fileName?: string } }>("/api/servers/:id/pumpkin-plugins/url", async (req) => {
    const dir = pumpkinPluginsDir(req.params.id);
    await files.ensureDir(dir);
    const rawUrl = String(req.body?.url ?? "").trim();
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new HttpError(400, "invalid_url");
    }
    if (parsed.protocol !== "https:") throw new HttpError(400, "invalid_url");
    const guessed = path.basename(parsed.pathname) || "plugin.wasm";
    const base = path.basename(String(req.body?.fileName ?? guessed).trim() || guessed);
    const fileName = base.toLowerCase().endsWith(".wasm") ? base : `${base}.wasm`;
    const dest = files.safeJoin(dir, fileName);
    await downloadTo(parsed.toString(), dest);
    await files.chownForServer(dest);
    return { fileName, restartNeeded: await runtime.isRunning(req.params.id) };
  });

  app.delete<IdParams & { Querystring: { file: string } }>("/api/servers/:id/pumpkin-plugins", async (req) => {
    const dir = pumpkinPluginsDir(req.params.id);
    await files.remove(dir, path.basename(String(req.query.file ?? "")));
    return { ok: true, restartNeeded: await runtime.isRunning(req.params.id) };
  });

  // ---- Players ----

  app.get<IdParams>("/api/servers/:id/players", async (req) => {
    const s = servers.get(req.params.id);
    const [online, lists] = await Promise.all([players.online(s), players.lists(s)]);
    return { online, ...lists, whitelistEnabled: s.properties.whitelist };
  });

  app.post<IdParams & { Body: { list: PlayerList; name: string; add: boolean } }>("/api/servers/:id/players", async (req) => {
    const s = servers.get(req.params.id);
    const { list, name, add } = req.body ?? ({} as never);
    if (!["whitelist", "ops", "banned"].includes(list)) throw new HttpError(400, "bad_request");
    return { output: await players.change(s, list, name, Boolean(add)) };
  });

  app.post<IdParams & { Body: { name: string } }>("/api/servers/:id/players/kick", async (req) => {
    return { output: await players.kick(servers.get(req.params.id), req.body?.name) };
  });

  // ---- Files ----

  const root = (req: FastifyRequest) => {
    const id = (req.params as { id: string }).id;
    servers.get(id);
    return files.serverDir(id);
  };

  app.get<IdParams & { Querystring: { path?: string } }>("/api/servers/:id/files", async (req) => ({
    entries: await files.listDir(root(req), req.query.path ?? ""),
  }));

  app.get<IdParams & { Querystring: { path: string } }>("/api/servers/:id/files/content", async (req) => ({
    content: await files.readText(root(req), req.query.path),
  }));

  app.put<IdParams & { Body: { path: string; content: string } }>("/api/servers/:id/files/content", async (req) => {
    await files.writeText(root(req), req.body.path, String(req.body.content ?? ""));
    return { ok: true };
  });

  app.delete<IdParams & { Querystring: { path: string } }>("/api/servers/:id/files", async (req) => {
    await files.remove(root(req), req.query.path);
    return { ok: true };
  });

  app.post<IdParams & { Body: { path: string } }>("/api/servers/:id/files/mkdir", async (req) => {
    await files.mkdir(root(req), req.body.path);
    return { ok: true };
  });

  app.post<IdParams & { Body: { from: string; to: string } }>("/api/servers/:id/files/rename", async (req) => {
    await files.rename(root(req), req.body.from, req.body.to);
    return { ok: true };
  });

  app.post<IdParams & { Querystring: { path?: string } }>("/api/servers/:id/files/upload", async (req) => {
    const dir = files.safeJoin(root(req), req.query.path ?? "");
    let count = 0;
    for await (const part of req.files()) {
      const dest = files.safeJoin(dir, path.basename(part.filename));
      await pipeline(part.file, fs.createWriteStream(dest));
      await files.chownForServer(dest);
      count++;
    }
    return { uploaded: count };
  });

  app.get<IdParams & { Querystring: { path: string } }>("/api/servers/:id/files/download", async (req, reply) => {
    const p = files.safeJoin(root(req), req.query.path);
    if (fs.statSync(p).isDirectory()) throw new HttpError(400, "is_directory");
    reply.header("Content-Disposition", `attachment; filename="${path.basename(p).replace(/"/g, "")}"`);
    return reply.type("application/octet-stream").send(fs.createReadStream(p));
  });

  app.get<IdParams & { Querystring: { path?: string } }>("/api/servers/:id/files/download-all", async (req, reply) => {
    const s = servers.get(req.params.id);
    const rel = String(req.query.path ?? "").trim();
    const dir = files.safeJoin(files.serverDir(s.id), rel);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(404, "not_found");
    const entries = await fsp.readdir(dir);
    if (entries.length === 0) throw new HttpError(400, "empty_folder");
    const label = (rel ? path.basename(dir) : s.name).replace(/[^A-Za-z0-9._-]/g, "_") || "server";
    reply.header("Content-Disposition", `attachment; filename="${label}.tar.gz"`);
    const body = tar.c({ gzip: true, cwd: dir, portable: true }, entries) as unknown as NodeJS.ReadableStream;
    return reply.type("application/gzip").send(body);
  });

  // ---- Backups ----

  app.get<IdParams>("/api/servers/:id/backups", async (req) => {
    const s = servers.get(req.params.id);
    return { backups: await backups.list(s.id), running: backups.isRunning(s.id), schedule: s.backup, diskBytes: await backups.usage(s.id) };
  });

  app.post<IdParams>("/api/servers/:id/backups", async (req) => ({ file: await backups.create(servers.get(req.params.id)) }));

  app.post<IdParams & { Body: { file: string } }>("/api/servers/:id/backups/restore", async (req) => {
    await backups.restore(servers.get(req.params.id), req.body?.file);
    return { ok: true };
  });

  app.delete<IdParams & { Querystring: { file: string } }>("/api/servers/:id/backups", async (req) => {
    servers.get(req.params.id);
    await backups.remove(req.params.id, req.query.file);
    return { ok: true };
  });

  app.get<IdParams & { Querystring: { file: string } }>("/api/servers/:id/backups/download", async (req, reply) => {
    servers.get(req.params.id);
    const p = backups.pathOf(req.params.id, req.query.file);
    if (!fs.existsSync(p)) throw new HttpError(404, "backup_not_found");
    const isFolder = fs.statSync(p).isDirectory();
    reply.header("Content-Disposition", `attachment; filename="${path.basename(p)}${isFolder ? ".tar.gz" : ""}"`);
    // Incremental backups are folders: pack them on the fly.
    const body = isFolder ? (tar.c({ gzip: true, cwd: p, portable: true }, backupEntries(p)) as unknown as NodeJS.ReadableStream) : fs.createReadStream(p);
    return reply.type("application/gzip").send(body);
  });

  // ---- Network ----

  app.get("/api/network", async () => {
    const pub = store.settings.network.publicIp || (await publicIp().catch(() => undefined));
    return {
      lanIp: store.settings.network.lanIp || lanIp(),
      publicIp: pub,
      cgnat: pub ? isCgnat(pub) : false,
      upnp: store.settings.network.upnp,
      cloudflare: { connected: Boolean(store.settings.cloudflare), tokenUrl: tokenTemplateUrl() },
      playit: { connected: playit.connected, agentRunning: playit.connected ? await playit.agentRunning() : false },
    };
  });

  app.post<IdParams>("/api/servers/:id/network/open-port", async (req) => {
    const s = servers.get(req.params.id);
    try {
      await openPort(s.port);
    } catch (e) {
      throw new HttpError(502, (e as Error).message === "upnp_timeout" ? "upnp_timeout" : "upnp_failed");
    }
    return { ok: true };
  });

  app.post<IdParams>("/api/servers/:id/network/check", async (req) => {
    const s = servers.get(req.params.id);
    const a = servers.address(s);
    const target = a.domain ?? a.public;
    if (!target) throw new HttpError(502, "public_ip_unknown");
    return { target, portMapped: isMapped(s.port), ...(await checkReachable(target)) };
  });

  app.post<{ Body: { token: string } }>("/api/network/cloudflare", async (req) => {
    const token = String(req.body?.token ?? "").trim();
    await verifyToken(token);
    const zones = await listZones(token);
    if (!zones.length) throw new HttpError(400, "cloudflare_no_zones");
    store.settings.cloudflare = { token };
    store.save();
    return { zones };
  });

  app.get("/api/network/cloudflare/zones", async () => {
    const t = store.settings.cloudflare?.token;
    if (!t) throw new HttpError(400, "cloudflare_not_connected");
    return { zones: await listZones(t) };
  });

  app.delete("/api/network/cloudflare", async () => {
    for (const s of store.servers) if (s.domain) await servers.removeDomain(s).catch(() => {});
    delete store.settings.cloudflare;
    store.save();
    return { ok: true };
  });

  app.put<IdParams & { Body: { zoneId: string; zoneName: string; name: string } }>("/api/servers/:id/domain", async (req) => {
    const { zoneId, zoneName, name } = req.body ?? ({} as never);
    if (!zoneId || !zoneName || !isValidSubdomain(String(name ?? ""))) throw new HttpError(400, "invalid_domain");
    return { domain: await servers.setDomain(req.params.id, zoneId, zoneName, String(name)) };
  });

  app.delete<IdParams>("/api/servers/:id/domain", async (req) => {
    await servers.removeDomain(servers.get(req.params.id));
    return { ok: true };
  });

  app.post("/api/network/playit/claim", async () => playit.startClaim());
  app.get("/api/network/playit/claim", async () => playit.pollClaim());
  app.delete("/api/network/playit", async () => {
    for (const s of store.servers) if (s.tunnel) await servers.disableTunnel(s.id).catch(() => {});
    await playit.disconnect();
    return { ok: true };
  });

  app.post<IdParams>("/api/servers/:id/tunnel", async (req) => ({ tunnel: await servers.enableTunnel(req.params.id) }));
  app.delete<IdParams>("/api/servers/:id/tunnel", async (req) => {
    await servers.disableTunnel(req.params.id);
    return { ok: true };
  });

  // ---- Frontend ----

  const staticDir =
    deps.staticDir ?? process.env.STATIC_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../frontend/dist");
  if (fs.existsSync(staticDir)) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          res.header("Cache-Control", "no-cache");
        }
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.status(404).send({ error: "not_found", params: {} });
      reply.header("Cache-Control", "no-cache");
      return reply.sendFile("index.html");
    });
  }

  return { app, store, runtime, servers, backups, playit, auth };
}
