import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./config.js";
import type { Runtime, ServerStats, ServerStatus, StartOptions } from "./runtime.js";
import { dirSize, ensureDir, serverDir } from "./files.js";
import { backupDir } from "./paths.js";
import { defaultGameOptions, gameOf, isJavaMinecraft, isMinecraft, metaFor } from "./games.js";
import { SERVER_TYPES, contentKind, defaultProperties, parseChunkyProgress } from "./minecraft.js";
import { applyDomain, deleteRecord, fqdn } from "./network/cloudflare.js";
import { lanIp, publicIp } from "./network/ip.js";
import type { Playit } from "./network/playit.js";
import { closePort, openPort } from "./network/upnp.js";
import type { Players } from "./players.js";
import { portFree } from "./ports.js";
import { assertServerLimits, containerMemoryMB, effectiveCpus, reserved } from "./resources.js";
import { detectServices, serviceById } from "./services.js";
import { HttpError, type ExtraPort, type ServerConfig, type ServerType, type Store } from "./store.js";
import * as modrinth from "./modrinth.js";
import { listVersions } from "./versions.js";
import { prepareBase, sameBase, startMove, type CopyJob } from "./storage.js";

export const SIZE_PRESETS = {
  small: { memoryMB: 2048 },
  medium: { memoryMB: 4096 },
  large: { memoryMB: 8192 },
} as const;

export interface CreateServerInput {
  name: string;
  type: ServerType;
  version?: string;
  size?: keyof typeof SIZE_PRESETS;
  /** Chosen by the user; 20 (the Minecraft default) when a client leaves it out. */
  maxPlayers?: number;
  memoryMB?: number;
  cpus?: number;
  port?: number;
  start?: boolean;
  /** Storage base on another disk (see storage.ts); unset = the data folder. */
  storage?: string;
  /** Install Chunky and pre-generate this many blocks around spawn on the first start. */
  pregen?: { radius: number };
  /** Automatic backups; everyHours 0 turns them off. Default: daily. */
  backup?: { everyHours?: number };
  /** Short user note shown on the dashboard card. */
  note?: string;
  /** Optional accent color tag for visual distinction. */
  accent?: string;
  /** Game-specific options (Valheim world/password/crossplay, Factorio saveName, etc.). */
  gameOptions?: Record<string, string | number | boolean>;
}

/** Modrinth project of Chunky, the world pre-generator (plugin and mod). */
export const CHUNKY_PROJECT = "chunky";

const ACCENTS = new Set(["blue", "emerald", "amber", "rose", "violet", "cyan"]);

/** Ports and protocols already given out to servers, as "tcp:25565". */
function takenPorts(servers: ServerConfig[], except?: { id: string; keep: ExtraPort[] }) {
  const taken = new Set<string>();
  for (const s of servers) {
    const meta = metaFor(s.type);
    for (let i = 0; i < meta.portSpan; i++) taken.add(`${meta.protocol}:${s.port + i}`);
    const extras = except && s.id === except.id ? except.keep : (s.extraPorts ?? []);
    for (const p of extras) taken.add(`${p.protocol}:${p.hostPort}`);
  }
  return taken;
}

interface Live {
  status: ServerStatus;
  stats: ServerStats | null;
  players: { online: number; max: number; names: string[] };
}

export class Servers {
  /** Latest status and usage of each server, refreshed in the background. */
  live = new Map<string, Live>();
  private busy = new Set<string>();
  /** Running or finished moves to another disk, by server id ("backups" for the backups folder). */
  moves = new Map<string, CopyJob>();
  private pregenStarting = new Set<string>();
  /** Servers whose unfinished pre-generation was already resumed during the current run. */
  private pregenResumed = new Set<string>();
  private lastPublicIp?: string;

  constructor(
    private store: Store,
    private runtime: Runtime,
    private players: Players,
    private playit: Playit,
  ) {}

  get(id: string) {
    const s = this.store.server(id);
    if (!s) throw new HttpError(404, "server_not_found");
    return s;
  }

  private cpuDefault() {
    const lim = this.store.settings.limits.cpus;
    return Math.max(1, Math.min(2, lim || 2));
  }

  async nextPort(exclude?: string, type: ServerType = "PAPER") {
    const meta = metaFor(type);
    const used = takenPorts(this.store.servers.filter((s) => s.id !== exclude));
    const step = Math.max(1, meta.portSpan);
    for (let p = meta.defaultPort; p < meta.defaultPort + 200 && p + meta.portSpan <= 65535; p += step) {
      let ok = true;
      for (let i = 0; i < meta.portSpan; i++) {
        if (used.has(`${meta.protocol}:${p + i}`) || !(await portFree(p + i, meta.protocol))) {
          ok = false;
          break;
        }
      }
      if (ok) return p;
    }
    throw new HttpError(409, "no_free_port");
  }

  async create(input: CreateServerInput) {
    const name = String(input.name ?? "").trim().slice(0, 40);
    if (!name) throw new HttpError(400, "name_required");
    if (!SERVER_TYPES.includes(input.type)) throw new HttpError(400, "invalid_type");
    const meta = metaFor(input.type);
    const preset = SIZE_PRESETS[input.size ?? "small"] ?? SIZE_PRESETS.small;
    const maxPlayers = Math.round(Number(input.maxPlayers ?? meta.defaultMaxPlayers));
    if (!Number.isFinite(maxPlayers) || maxPlayers < 1 || maxPlayers > 500) throw new HttpError(400, "invalid_max_players");
    const memoryMB = Math.round(input.memoryMB ?? (input.size ? preset.memoryMB : meta.defaultMemoryMB));
    const cpus = Number(input.cpus ?? this.cpuDefault());
    assertServerLimits(this.store.settings, memoryMB, cpus, input.type);

    let version = input.version;
    if (!version || version.toUpperCase() === "LATEST") {
      if (isJavaMinecraft(input.type)) {
        // Pin a concrete version so worlds and plugins don't break on a surprise update.
        const versions = await listVersions(input.type).catch(() => {
          throw new HttpError(502, "versions_unavailable");
        });
        version = versions[0];
      } else {
        const versions = await listVersions(input.type).catch(() => ["latest"]);
        version = versions[0] ?? "latest";
      }
    }
    if (isJavaMinecraft(input.type)) {
      if (!/^\d+\.\d+(\.\d+)?$/.test(version)) throw new HttpError(400, "invalid_version");
    } else {
      if (!/^[A-Za-z0-9._+-]{1,40}$/.test(version)) throw new HttpError(400, "invalid_version");
    }

    const pregenRadius = input.pregen ? Math.round(Number(input.pregen.radius)) : undefined;
    if (pregenRadius !== undefined) {
      if (!contentKind(input.type)) throw new HttpError(400, "no_plugins_for_vanilla");
      if (!Number.isFinite(pregenRadius) || pregenRadius < 100 || pregenRadius > 30000) throw new HttpError(400, "invalid_radius");
    }
    const storage = input.storage ? await prepareBase(input.storage) : undefined;

    let port = input.port ? Number(input.port) : await this.nextPort(undefined, input.type);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new HttpError(400, "invalid_port");
    if (this.store.servers.some((s) => s.port === port && metaFor(s.type).protocol === meta.protocol)) throw new HttpError(409, "port_in_use", { port });

    const note = input.note ? String(input.note).trim().slice(0, 80) : undefined;
    const accent = input.accent && ACCENTS.has(input.accent) ? input.accent : undefined;
    const gameOptions = { ...defaultGameOptions(input.type, name), ...(input.gameOptions ?? {}) };

    const s: ServerConfig = {
      id: crypto.randomBytes(4).toString("hex"),
      name,
      type: input.type,
      version,
      memoryMB,
      cpus,
      port,
      properties: defaultProperties(name, maxPlayers),
      advanced: {},
      autoStart: true,
      projects: [],
      backup: { everyHours: Math.max(0, Math.min(168, Number(input.backup?.everyHours ?? 24) || 0)), keep: 7, mode: "incremental" },
      storage: storage && !sameBase(storage, DATA_DIR) ? storage : undefined,
      ...(note ? { note } : {}),
      ...(accent ? { accent } : {}),
      ...(Object.keys(gameOptions).length ? { gameOptions } : {}),
      createdAt: new Date().toISOString(),
    };
    this.store.servers.push(s);
    this.store.save();
    await ensureDir(serverDir(s.id));

    // Chunky goes in before the first start, so the world is pre-generated right away.
    let pregenError: HttpError | undefined;
    if (pregenRadius !== undefined) {
      try {
        const installed = await modrinth.install(s, CHUNKY_PROJECT);
        this.store.updateServer(s.id, (x) => {
          for (const p of installed) x.projects = [...x.projects.filter((q) => q.projectId !== p.projectId), p];
          x.pregen = { radius: pregenRadius, state: "pending" };
        });
      } catch (e) {
        console.error(`[chunky] ${s.name}:`, e);
        pregenError = e instanceof HttpError ? e : new HttpError(502, "chunky_install_failed");
      }
    }
    let startError: HttpError | undefined;
    if (input.start !== false) {
      try {
        await this.checkCanStart(s.id);
        this.markStarting(s.id);
        // Brand-new servers always check for the latest Docker image.
        this.start(s.id, { pullLatest: true }).catch((e) => console.error(`[start] ${s.name}:`, e));
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        // The server is created; tell the user why it could not start yet.
        startError = e;
      }
    }
    return { server: s, startError, pregenError };
  }

  async update(id: string, patch: Partial<ServerConfig>) {
    const s = this.get(id);
    const next: ServerConfig = structuredClone(s);
    if (patch.name !== undefined) next.name = String(patch.name).trim().slice(0, 40) || s.name;
    if (patch.memoryMB !== undefined) next.memoryMB = Math.round(Number(patch.memoryMB));
    if (patch.cpus !== undefined) next.cpus = Number(patch.cpus);
    if (patch.version !== undefined) {
      const ok = isJavaMinecraft(s.type) ? /^\d+\.\d+(\.\d+)?$/.test(patch.version) : /^[A-Za-z0-9._+-]{1,40}$/.test(patch.version);
      if (!ok) throw new HttpError(400, "invalid_version");
      next.version = patch.version;
    }
    if (patch.port !== undefined) {
      const port = Number(patch.port);
      const proto = metaFor(s.type).protocol;
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new HttpError(400, "invalid_port");
      if (this.store.servers.some((x) => x.id !== id && x.port === port && metaFor(x.type).protocol === proto)) throw new HttpError(409, "port_in_use", { port });
      next.port = port;
    }
    if (patch.properties) next.properties = { ...s.properties, ...patch.properties };
    if (patch.advanced) next.advanced = { ...s.advanced, ...patch.advanced };
    if (patch.autoStart !== undefined) next.autoStart = Boolean(patch.autoStart);
    if (patch.note !== undefined) {
      const n = String(patch.note ?? "").trim().slice(0, 80);
      if (n) next.note = n;
      else delete next.note;
    }
    if (patch.accent !== undefined) {
      if (patch.accent && ACCENTS.has(patch.accent)) next.accent = patch.accent;
      else delete next.accent;
    }
    if (patch.gameOptions) next.gameOptions = { ...(s.gameOptions ?? {}), ...patch.gameOptions };
    if (patch.backup) {
      next.backup = {
        ...s.backup,
        everyHours: Math.max(0, Math.min(168, Number(patch.backup.everyHours ?? s.backup.everyHours))),
        keep: Math.max(1, Math.min(100, Number(patch.backup.keep ?? s.backup.keep))),
        mode: patch.backup.mode === "full" ? "full" : patch.backup.mode === "incremental" ? "incremental" : s.backup.mode,
      };
    }
    assertServerLimits(this.store.settings, next.memoryMB, next.cpus, next.type);
    const portChanged = next.port !== s.port;
    Object.assign(s, next);
    this.store.save();
    if (portChanged) await this.refreshNetwork(s).catch(() => {});
    await this.balanceCpu();
    return { server: s, restartNeeded: await this.runtime.isRunning(id) };
  }

  async remove(id: string, deleteFiles: boolean) {
    const s = this.get(id);
    await this.runtime.stop(id).catch(() => {});
    await this.runtime.remove(id);
    await this.removeDomain(s).catch(() => {});
    if (s.tunnel) await this.playit.deleteTunnel(s.tunnel.tunnelId).catch(() => {});
    await closePort(s.port);
    for (const p of s.extraPorts ?? []) await closePort(this.publicPort(p), p.protocol === "udp" ? "UDP" : "TCP");
    this.store.data.servers = this.store.servers.filter((x) => x.id !== id);
    this.store.save();
    this.live.delete(id);
    if (deleteFiles) {
      await fsp.rm(serverDir(id), { recursive: true, force: true });
      await fsp.rm(backupDir(id), { recursive: true, force: true });
    }
  }

  private async runningServers() {
    const out: ServerConfig[] = [];
    for (const s of this.store.servers) if (await this.runtime.isRunning(s.id)) out.push(s);
    return out;
  }

  private async exclusive<T>(id: string, fn: () => Promise<T>) {
    if (this.busy.has(id)) throw new HttpError(409, "server_busy");
    this.busy.add(id);
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
    }
  }

  /** Throws right away if the server can't start, so the UI can explain why. */
  async checkCanStart(id: string) {
    const s = this.get(id);
    if (this.busy.has(id)) throw new HttpError(409, "server_busy");
    if (this.runtime.kind === "native" && !metaFor(s.type).supportsNative) {
      throw new HttpError(400, "docker_required_for_game", { game: gameOf(s.type) });
    }
    // Servers may add up to more than the global limit, but not one alone (e.g. after the limit was lowered).
    assertServerLimits(this.store.settings, s.memoryMB, s.cpus, s.type);
  }

  /** Immediately mark a server as starting so the UI never flashes "offline" before the async start kicks in. */
  markStarting(id: string) {
    this.setLive(id, { status: "starting" });
  }

  async start(id: string, opts?: StartOptions) {
    const s = this.get(id);
    await this.exclusive(id, async () => {
      assertServerLimits(this.store.settings, s.memoryMB, s.cpus, s.type);
      await ensureDir(serverDir(id));
      await this.syncServicePorts(id);
      this.setLive(id, { status: "starting" });
      try {
        await this.runtime.start(s, opts);
      } catch (e) {
        this.setLive(id, { status: "offline" });
        if ((e as { statusCode?: number }).statusCode === 500 && /port is already allocated|address already in use/i.test(String(e))) {
          throw new HttpError(409, "port_in_use", { port: s.port });
        }
        throw e;
      }
      if (this.store.settings.network.upnp) this.openRouterPorts(s);
    });
    await this.balanceCpu();
  }

  /** Pull the latest Docker image for this server and restart it if it was running. */
  async updateImage(id: string) {
    const s = this.get(id);
    if (!this.runtime.pullLatest) throw new HttpError(400, "bad_request");
    const wasRunning = await this.runtime.isRunning(id);
    await this.exclusive(id, async () => {
      this.setLive(id, { status: "downloading" });
      await this.runtime.pullLatest!(s);
      if (wasRunning) {
        this.setLive(id, { status: "stopping" });
        await this.runtime.stop(id).catch(() => {});
        this.setLive(id, { status: "starting" });
        await this.runtime.start(s);
      } else {
        this.setLive(id, { status: "offline" });
      }
    });
    if (wasRunning) await this.balanceCpu();
  }

  /** Port an extra port is reachable on: Docker publishes it under hostPort, a plain process only has its own. */
  private publicPort(p: ExtraPort) {
    return this.runtime.mapsPorts ? p.hostPort : p.containerPort;
  }

  /** Game port plus ports players' clients use (voice chat, Bedrock). Web maps stay in the home network. */
  private openRouterPorts(s: ServerConfig) {
    const meta = metaFor(s.type);
    const proto = meta.protocol === "udp" ? "UDP" : "TCP";
    for (let i = 0; i < meta.portSpan; i++) openPort(s.port + i, proto).catch(() => {});
    for (const p of s.extraPorts ?? []) {
      if (serviceById(p.service)?.kind === "game") openPort(this.publicPort(p), p.protocol === "udp" ? "UDP" : "TCP").catch(() => {});
    }
  }

  private async freeHostPort(preferred: number, protocol: "tcp" | "udp", taken: Set<string>) {
    for (let port = preferred; port < preferred + 200 && port <= 65535; port++) {
      if (!taken.has(`${protocol}:${port}`) && (await portFree(port, protocol))) return port;
    }
    throw new HttpError(409, "no_free_port");
  }

  /**
   * Publish the ports of plugins and mods that run their own service (web maps,
   * voice chat, Geyser). Detected from the jar files, so hand-added ones count too.
   * Returns true when the ports changed (the server needs a restart).
   */
  async syncServicePorts(id: string) {
    const s = this.get(id);
    const kind = contentKind(s.type);
    let files: string[] = [];
    if (kind) files = await fsp.readdir(path.join(serverDir(id), kind.dir)).catch(() => []);
    const found = detectServices([...files.filter((f) => f.endsWith(".jar")), ...s.projects.map((p) => p.title)]);
    const current = s.extraPorts ?? [];
    const keep = current.filter((p) => !p.service || found.some((f) => f.id === p.service));
    const taken = takenPorts(this.store.servers, { id, keep });
    const added: ExtraPort[] = [];
    for (const svc of found) {
      if (keep.some((p) => p.service === svc.id)) continue;
      // Skip if the user already maps this internal port by hand.
      if (keep.some((p) => p.containerPort === svc.containerPort && p.protocol === svc.protocol)) continue;
      const hostPort = await this.freeHostPort(svc.containerPort, svc.protocol, taken);
      taken.add(`${svc.protocol}:${hostPort}`);
      added.push({ containerPort: svc.containerPort, hostPort, protocol: svc.protocol, label: svc.label, service: svc.id });
    }
    const next = [...keep, ...added];
    const changed = next.length !== current.length || added.length > 0;
    if (changed) this.store.updateServer(id, (x) => (x.extraPorts = next));
    return changed;
  }

  /** Replace the ports the user added by hand (Expert settings). Detected ones are kept. */
  async setManualPorts(id: string, ports: Partial<ExtraPort>[]) {
    const s = this.get(id);
    if (!Array.isArray(ports) || ports.length > 20) throw new HttpError(400, "bad_request");
    const auto = (s.extraPorts ?? []).filter((p) => p.service);
    const manual: ExtraPort[] = ports.map((p) => ({
      containerPort: Number(p.containerPort),
      hostPort: Number(p.hostPort ?? p.containerPort),
      protocol: p.protocol === "udp" ? "udp" : "tcp",
      label: String(p.label ?? "").trim().slice(0, 40),
    }));
    const taken = takenPorts(this.store.servers.filter((x) => x.id !== id));
    taken.add(`tcp:${s.port}`);
    for (const p of auto) taken.add(`${p.protocol}:${p.hostPort}`);
    for (const p of manual) {
      const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;
      if (!valid(p.containerPort) || !valid(p.hostPort) || p.hostPort < 1024) throw new HttpError(400, "invalid_port");
      if (p.containerPort === 25565 && p.protocol === "tcp") throw new HttpError(400, "invalid_port");
      const key = `${p.protocol}:${p.hostPort}`;
      if (taken.has(key)) throw new HttpError(409, "port_in_use", { port: p.hostPort });
      taken.add(key);
    }
    this.store.updateServer(id, (x) => (x.extraPorts = [...auto, ...manual]));
    return { restartNeeded: await this.runtime.isRunning(id) };
  }

  /** Keep all running servers together within the global CPU limit. */
  async balanceCpu() {
    const running = await this.runningServers();
    const caps = effectiveCpus(running, this.store.settings.limits.cpus);
    for (const [id, cpus] of caps) await this.runtime.setCpus(id, cpus).catch(() => {});
    return caps;
  }

  async stop(id: string) {
    this.get(id);
    await this.exclusive(id, async () => {
      this.setLive(id, { status: "stopping" });
      await this.runtime.stop(id);
      this.setLive(id, { status: "offline", stats: null });
    });
    await this.balanceCpu();
  }

  async restart(id: string) {
    await this.stop(id);
    await this.start(id);
  }

  private setLive(id: string, patch: Partial<Live>) {
    const cur = this.live.get(id) ?? { status: "offline" as ServerStatus, stats: null, players: { online: 0, max: 0, names: [] } };
    this.live.set(id, { ...cur, ...patch });
  }

  /** Refresh status, usage and players of every server. Runs every few seconds. */
  async refresh() {
    await Promise.all(
      this.store.servers.map(async (s) => {
        const status = await this.runtime.status(s.id);
        const running = status === "online" || status === "starting" || status === "stopping";
        const stats = running ? await this.runtime.stats(s.id) : null;
        const players = status === "online" ? await this.players.quickOnline(s) : { online: 0, max: s.properties.maxPlayers, names: [] };
        this.live.set(s.id, { status, stats, players });
        if (status !== "online") this.pregenResumed.delete(s.id);
        else if (s.pregen?.state === "pending") void this.startPregen(s.id);
        else if (s.pregen?.state === "running" && !s.pregen.paused && !this.pregenResumed.has(s.id)) {
          // Chunky does not continue its task after a restart by itself (continue-on-restart is off by default).
          this.pregenResumed.add(s.id);
          void this.runtime.rcon(s.id, "chunky continue").catch((e) => console.error("[chunky]", e));
        }
      }),
    );
  }

  /** First start with Chunky: select the overworld, set the radius around spawn and start. */
  async startPregen(id: string) {
    if (this.pregenStarting.has(id)) return;
    this.pregenStarting.add(id);
    try {
      const s = this.get(id);
      if (!s.pregen || s.pregen.state !== "pending") return;
      // The world is called "world" unless changed; Chunky falls back to the first world otherwise.
      await this.runtime.rcon(id, "chunky world world").catch(() => "");
      const out = [await this.runtime.rcon(id, `chunky radius ${s.pregen.radius}`), await this.runtime.rcon(id, "chunky start")].join("\n");
      const failed = /unknown (or incomplete )?command|unknown command/i.test(out);
      this.store.updateServer(id, (x) => {
        if (x.pregen) x.pregen = { ...x.pregen, state: failed ? "failed" : "running", error: failed ? "chunky_missing" : undefined };
      });
      if (!failed) this.pregenResumed.add(id);
    } catch (e) {
      console.error("[chunky]", e);
    } finally {
      this.pregenStarting.delete(id);
    }
  }

  /** Remember whether the user paused or resumed Chunky, so a restart respects it. */
  notePregenCommand(id: string, cmd: string) {
    const m = cmd.trim().toLowerCase().match(/^(?:chunky:)?chunky\s+(pause|cancel|continue|start)\b/);
    if (!m) return;
    const paused = m[1] === "pause" || m[1] === "cancel";
    this.store.updateServer(id, (x) => {
      if (x.pregen) x.pregen = { ...x.pregen, paused, state: !paused && x.pregen.state !== "pending" ? "running" : x.pregen.state };
    });
    if (!paused) this.pregenResumed.add(id);
  }

  /** Pre-generation progress from the server log. */
  async pregenStatus(id: string) {
    const s = this.get(id);
    let progress = null;
    if (await this.runtime.isRunning(id)) {
      progress = parseChunkyProgress(await this.runtime.logTail(id, 400).catch(() => ""));
      if (progress?.state === "finished" && s.pregen && s.pregen.state !== "done") this.store.updateServer(id, (x) => x.pregen && (x.pregen.state = "done"));
      if (progress?.state === "running" && s.pregen?.state === "pending") this.store.updateServer(id, (x) => x.pregen && (x.pregen.state = "running"));
    }
    return { pregen: s.pregen ?? null, progress };
  }

  // ---- Storage ----

  /** Move a stopped server to another disk in the background. */
  async moveServer(id: string, to: string) {
    const s = this.get(id);
    if (this.moves.get(id)?.state === "copying") throw new HttpError(409, "move_in_progress");
    if (this.busy.has(id) || (await this.runtime.isRunning(id))) throw new HttpError(409, "server_must_be_stopped");
    const base = await prepareBase(to);
    if (sameBase(base, s.storage)) return { job: null };
    const job: CopyJob = { state: "copying", copied: 0, total: 0 };
    const from = serverDir(id);
    const dest = path.join(base, "servers", id);
    this.busy.add(id);
    try {
      const run = await startMove(from, dest, job, () => {
        this.store.updateServer(id, (x) => (x.storage = sameBase(base, DATA_DIR) ? undefined : base));
      });
      this.moves.set(id, job);
      void run.done.finally(() => this.busy.delete(id));
    } catch (e) {
      this.busy.delete(id);
      throw e;
    }
    return { job };
  }

  /** Move all backups to another disk in the background. */
  async moveBackups(to: string) {
    if (this.moves.get("backups")?.state === "copying") throw new HttpError(409, "move_in_progress");
    const base = await prepareBase(to);
    if (sameBase(base, this.store.settings.backupsStorage)) return { job: null };
    const job: CopyJob = { state: "copying", copied: 0, total: 0 };
    const from = path.dirname(backupDir("x"));
    const run = await startMove(from, path.join(base, "backups"), job, () => {
      this.store.settings.backupsStorage = sameBase(base, DATA_DIR) ? undefined : base;
      this.store.save();
    });
    this.moves.set("backups", job);
    void run.done;
    return { job };
  }

  view(s: ServerConfig) {
    const live = this.live.get(s.id);
    const meta = metaFor(s.type);
    return {
      ...s,
      game: meta.id,
      protocol: meta.protocol,
      supportsNative: meta.supportsNative,
      status: this.runtime.pulling.has(s.id) ? "downloading" : (live?.status ?? "offline"),
      stage: this.runtime.stage?.get(s.id) ?? null,
      downloadProgress: this.runtime.pulling.get(s.id),
      problem: this.runtime.problem?.(s.id) ?? null,
      stats: live?.stats ?? null,
      players: live?.players ?? { online: 0, max: s.properties.maxPlayers, names: [] },
      containerMemoryMB: containerMemoryMB(s.memoryMB, s.type),
      address: this.address(s),
      services: this.services(s),
      storagePath: s.storage ?? DATA_DIR,
      move: this.moves.get(s.id) ?? null,
    };
  }

  /** Extra ports as the UI shows them: web maps get a link, game services an address. */
  services(s: ServerConfig) {
    const lan = this.store.settings.network.lanIp || lanIp() || "localhost";
    return (s.extraPorts ?? []).map((ep) => {
      // Without Docker a plugin is reachable only on its own port.
      const p = { ...ep, hostPort: this.publicPort(ep) };
      const svc = serviceById(p.service);
      return {
        ...p,
        kind: svc?.kind ?? "other",
        url: svc?.kind === "web" ? `http://${lan}:${p.hostPort}` : undefined,
        address: `${lan}:${p.hostPort}`,
      };
    });
  }

  address(s: ServerConfig) {
    const lan = this.store.settings.network.lanIp || lanIp();
    const pub = this.store.settings.network.publicIp || this.lastPublicIp;
    const omitPort = isMinecraft(s.type) && s.port === 25565;
    const withPort = (h?: string) => (h ? (omitPort ? h : `${h}:${s.port}`) : undefined);
    return {
      lan: withPort(lan),
      public: withPort(pub),
      domain: s.domain ? fqdn(s.domain.name, s.domain.zoneName) : undefined,
      tunnel: s.tunnel?.address,
    };
  }

  async usage() {
    const running = this.store.servers.filter((s) => {
      const st = this.live.get(s.id)?.status;
      return st === "online" || st === "starting" || st === "stopping";
    });
    const used = [...this.live.values()].reduce(
      (acc, l) => ({ memoryMB: acc.memoryMB + (l.stats?.memoryMB ?? 0), cpuPercent: acc.cpuPercent + (l.stats?.cpuPercent ?? 0) }),
      { memoryMB: 0, cpuPercent: 0 },
    );
    // The data folder plus servers and backups kept on other disks.
    const outside = (p: string) => path.relative(DATA_DIR, p).startsWith("..");
    const dirs = [DATA_DIR, ...this.store.servers.map((s) => serverDir(s.id)).filter(outside)];
    const bk = path.dirname(backupDir("x"));
    if (outside(bk)) dirs.push(bk);
    const disk = await dirSizeCached(dirs);
    return { limits: this.store.settings.limits, reserved: reserved(running), used, diskBytes: disk };
  }

  // ---- Domain (Cloudflare) ----

  async setDomain(id: string, zoneId: string, zoneName: string, name: string) {
    const s = this.get(id);
    const token = this.store.settings.cloudflare?.token;
    if (!token) throw new HttpError(400, "cloudflare_not_connected");
    const host = fqdn(name, zoneName);
    const taken = this.store.servers.find((x) => x.id !== id && x.domain && fqdn(x.domain.name, x.domain.zoneName) === host);
    if (taken) throw new HttpError(409, "domain_in_use", { name: taken.name });
    const ip = await this.currentPublicIp();
    // Moving to a different name: clean up the old records first.
    if (s.domain && fqdn(s.domain.name, s.domain.zoneName) !== host) await this.removeDomain(s);
    const ids = await applyDomain(token, zoneId, host, ip, s.port, s.domain?.zoneId === zoneId ? s.domain : {});
    this.store.updateServer(id, (x) => (x.domain = { zoneId, zoneName, name, ...ids }));
    return host;
  }

  async removeDomain(s: ServerConfig) {
    const token = this.store.settings.cloudflare?.token;
    if (s.domain && token) {
      if (s.domain.aRecordId) await deleteRecord(token, s.domain.zoneId, s.domain.aRecordId);
      if (s.domain.srvRecordId) await deleteRecord(token, s.domain.zoneId, s.domain.srvRecordId);
    }
    if (this.store.server(s.id)) this.store.updateServer(s.id, (x) => delete x.domain);
  }

  private async currentPublicIp(force = false) {
    const ip = this.store.settings.network.publicIp || (await publicIp(force).catch(() => undefined));
    if (!ip) throw new HttpError(502, "public_ip_unknown");
    this.lastPublicIp = ip;
    return ip;
  }

  /** Re-apply DNS records, e.g. after the port changed. */
  async refreshNetwork(s: ServerConfig) {
    const token = this.store.settings.cloudflare?.token;
    if (token && s.domain) {
      const ip = await this.currentPublicIp();
      const ids = await applyDomain(token, s.domain.zoneId, fqdn(s.domain.name, s.domain.zoneName), ip, s.port, s.domain);
      this.store.updateServer(s.id, (x) => Object.assign(x.domain!, ids));
    }
  }

  /** Dynamic DNS: when the home IP changes, point every domain at the new one. */
  async ddnsTick() {
    let ip: string;
    try {
      ip = await this.currentPublicIp(true);
    } catch {
      return;
    }
    const changed = this.lastDdnsIp !== undefined && this.lastDdnsIp !== ip;
    const first = this.lastDdnsIp === undefined;
    this.lastDdnsIp = ip;
    if (!changed && !first) return;
    for (const s of this.store.servers) {
      if (s.domain) await this.refreshNetwork(s).catch((e) => console.error(`[ddns] ${s.name}:`, e));
    }
  }
  private lastDdnsIp?: string;

  // ---- Tunnel (playit.gg) ----

  async enableTunnel(id: string) {
    const s = this.get(id);
    if (s.tunnel) return s.tunnel;
    const t = await this.playit.createTunnel(`ZimaMC ${s.name}`, s.port);
    this.store.updateServer(id, (x) => (x.tunnel = { tunnelId: t.id }));
    return this.get(id).tunnel!;
  }

  async disableTunnel(id: string) {
    const s = this.get(id);
    if (s.tunnel) await this.playit.deleteTunnel(s.tunnel.tunnelId);
    this.store.updateServer(id, (x) => delete x.tunnel);
  }

  async tunnelTick() {
    // The desktop app's agent is a process of ZimaMC, not a container that Docker restarts.
    if (this.playit.connected && this.store.servers.some((s) => s.tunnel) && !(await this.runtime.agentRunning())) {
      await this.playit.startAgent().catch((e) => console.error("[playit]", e));
    }
    for (const s of this.store.servers) {
      if (s.tunnel && !s.tunnel.address) {
        const address = await this.playit.tunnelAddress(s.tunnel.tunnelId).catch(() => undefined);
        if (address) this.store.updateServer(s.id, (x) => (x.tunnel!.address = address));
      }
    }
  }

  /** On boot: start servers marked auto-start that Docker did not already bring back. */
  async autoStart() {
    await this.runtime.recover?.(this.store.servers).catch((e) => console.error("[recover]", e));
    // Pick up web maps and other add-ons installed before this version or by hand.
    for (const s of this.store.servers) await this.syncServicePorts(s.id).catch(() => false);
    for (const s of this.store.servers) {
      if (s.autoStart && !(await this.runtime.isRunning(s.id))) {
        await this.start(s.id).catch((e) => console.error(`[autostart] ${s.name}:`, e));
      }
      if (s.autoStart && this.store.settings.network.upnp) this.openRouterPorts(s);
    }
  }
}

let diskCache: { at: number; bytes: number } | undefined;
let diskScan: Promise<void> | undefined;
function dirSizeCached(dirs: string[]): number {
  const stale = !diskCache || Date.now() - diskCache.at > 120_000;
  if (stale && !diskScan) {
    diskScan = (async () => {
      let bytes = 0;
      for (const d of dirs) bytes += await dirSize(d).catch(() => 0);
      diskCache = { at: Date.now(), bytes };
    })().finally(() => {
      diskScan = undefined;
    });
  }
  return diskCache?.bytes ?? 0;
}
