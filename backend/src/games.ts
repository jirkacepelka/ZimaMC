import fsp from "node:fs/promises";
import path from "node:path";
import { MC_GID, MC_IMAGE, MC_UID, toHostPath } from "./config.js";
import { chownForServer } from "./files.js";
import { containerEnv, imageTag } from "./minecraft.js";
import { serverDir } from "./paths.js";
import type { ServerConfig, ServerType } from "./store.js";

export type GameId = "minecraft" | "valheim" | "factorio" | "palworld" | "terraria";

export interface GameMeta {
  id: GameId;
  defaultPort: number;
  protocol: "tcp" | "udp";
  /** Extra consecutive ports reserved alongside the main port (e.g. Valheim uses port and port+1). */
  portSpan: number;
  defaultMemoryMB: number;
  minMemoryMB: number;
  /** Extra container overhead beyond configured memoryMB. */
  memoryOverheadMB: (memoryMB: number) => number;
  defaultMaxPlayers: number;
  supportsNative: boolean;
  supportsRcon: boolean;
  supportsPlayers: boolean;
}

export const PUMPKIN_IMAGE = process.env.PUMPKIN_IMAGE ?? "ghcr.io/pumpkin-mc/pumpkin:latest";
export const VALHEIM_IMAGE = process.env.VALHEIM_IMAGE ?? "lloesche/valheim-server:latest";
export const FACTORIO_IMAGE = process.env.FACTORIO_IMAGE ?? "factoriotools/factorio:stable";
export const PALWORLD_IMAGE = process.env.PALWORLD_IMAGE ?? "thijsvanloef/palworld-server-docker:latest";
export const TERRARIA_IMAGE = process.env.TERRARIA_IMAGE ?? "ryshe/terraria:latest";

export function gameOf(type: ServerType): GameId {
  switch (type) {
    case "VALHEIM":
      return "valheim";
    case "FACTORIO":
      return "factorio";
    case "PALWORLD":
      return "palworld";
    case "TERRARIA":
      return "terraria";
    default:
      return "minecraft";
  }
}

export function isMinecraft(type: ServerType) {
  return gameOf(type) === "minecraft";
}

export function isJavaMinecraft(type: ServerType) {
  return isMinecraft(type) && type !== "PUMPKIN";
}

export function isRustMinecraft(type: ServerType) {
  return type === "PUMPKIN";
}

export function metaFor(type: ServerType): GameMeta {
  switch (type) {
    case "PUMPKIN":
      return {
        id: "minecraft",
        defaultPort: 25565,
        protocol: "tcp",
        portSpan: 1,
        defaultMemoryMB: 512,
        minMemoryMB: 256,
        memoryOverheadMB: () => 128,
        defaultMaxPlayers: 20,
        supportsNative: true,
        supportsRcon: false,
        supportsPlayers: false,
      };
    case "VALHEIM":
      return {
        id: "valheim",
        defaultPort: 2456,
        protocol: "udp",
        portSpan: 2,
        defaultMemoryMB: 3072,
        minMemoryMB: 2048,
        memoryOverheadMB: () => 512,
        defaultMaxPlayers: 10,
        supportsNative: false,
        supportsRcon: false,
        supportsPlayers: false,
      };
    case "FACTORIO":
      return {
        id: "factorio",
        defaultPort: 34197,
        protocol: "udp",
        portSpan: 1,
        defaultMemoryMB: 1024,
        minMemoryMB: 512,
        memoryOverheadMB: () => 256,
        defaultMaxPlayers: 16,
        supportsNative: false,
        supportsRcon: false,
        supportsPlayers: false,
      };
    case "PALWORLD":
      return {
        id: "palworld",
        defaultPort: 8211,
        protocol: "udp",
        portSpan: 1,
        defaultMemoryMB: 6144,
        minMemoryMB: 4096,
        memoryOverheadMB: () => 1024,
        defaultMaxPlayers: 16,
        supportsNative: false,
        supportsRcon: true,
        supportsPlayers: false,
      };
    case "TERRARIA":
      return {
        id: "terraria",
        defaultPort: 7777,
        protocol: "tcp",
        portSpan: 1,
        defaultMemoryMB: 1024,
        minMemoryMB: 512,
        memoryOverheadMB: () => 256,
        defaultMaxPlayers: 16,
        supportsNative: false,
        supportsRcon: false,
        supportsPlayers: false,
      };
    default:
      return {
        id: "minecraft",
        defaultPort: 25565,
        protocol: "tcp",
        portSpan: 1,
        defaultMemoryMB: 2048,
        minMemoryMB: 512,
        memoryOverheadMB: (m) => Math.max(512, Math.round(m * 0.25)),
        defaultMaxPlayers: 20,
        supportsNative: true,
        supportsRcon: true,
        supportsPlayers: true,
      };
  }
}

export function defaultGameOptions(type: ServerType, name: string): Record<string, string | number | boolean> {
  const safeName = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 24) || "world";
  switch (type) {
    case "VALHEIM":
      return {
        worldName: safeName,
        password: "valheim",
        public: false,
        crossplay: true,
        bepinex: false,
      };
    case "FACTORIO":
      return {
        saveName: safeName,
        public: false,
        pauseWhenEmpty: true,
      };
    case "PALWORLD":
      return {
        password: "",
        adminPassword: "admin",
        community: false,
      };
    case "TERRARIA":
      return {
        worldName: safeName,
        worldSize: 2,
        difficulty: 0,
        password: "",
      };
    default:
      return {};
  }
}

function tomlStr(v: string) {
  return JSON.stringify(v);
}

/**
 * Write Pumpkin's configuration.toml before starting the Rust server so ZimaMC's
 * port, MOTD, max players, difficulty, gamemode and online mode always apply.
 */
export async function writePumpkinConfig(dir: string, s: ServerConfig, listenPort: number) {
  const p = s.properties;
  const diff = p.difficulty.charAt(0).toUpperCase() + p.difficulty.slice(1);
  const mode = p.gamemode.charAt(0).toUpperCase() + p.gamemode.slice(1);
  const file = path.join(dir, "configuration.toml");
  const lines = [
    "# Managed by ZimaMC for Pumpkin (Rust Minecraft server)",
    `server_address = ${tomlStr(`0.0.0.0:${listenPort}`)}`,
    `seed = ""`,
    `max_players = ${p.maxPlayers}`,
    `view_distance = ${Math.max(2, Math.min(32, p.viewDistance))}`,
    `simulation_distance = ${Math.max(2, Math.min(32, p.viewDistance))}`,
    `default_difficulty = ${tomlStr(diff)}`,
    `default_gamemode = ${tomlStr(mode)}`,
    `allow_chat_reports = false`,
    `white_list = ${p.whitelist}`,
    `online_mode = ${p.onlineMode}`,
    `motd = ${tomlStr(p.motd || s.name)}`,
    `use_console = true`,
    "",
    "[networking.java]",
    `address = ${tomlStr(`0.0.0.0:${listenPort}`)}`,
    `motd = ${tomlStr(p.motd || s.name)}`,
    "",
    "[pvp]",
    `enabled = ${p.pvp}`,
    "",
  ];
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(file, lines.join("\n"), "utf8");
  await chownForServer(dir);
  await chownForServer(file);
  await chownForServer(path.join(dir, "world"));
  await fsp.chmod(dir, 0o775).catch(() => {});
}

export interface DockerContainerSpec {
  image: string;
  user?: string;
  env: Record<string, string>;
  binds: string[];
  exposedPorts: Record<string, Record<string, never>>;
  portBindings: Record<string, { HostPort: string }[]>;
  capAdd?: string[];
  stopTimeout: number;
  prepare?: () => Promise<void>;
}

/** Build the Docker container configuration for any supported game or Minecraft engine. */
export function dockerSpec(s: ServerConfig): DockerContainerSpec {
  const dir = serverDir(s.id);
  const hostDir = toHostPath(dir);
  const extraExposed: [string, Record<string, never>][] = (s.extraPorts ?? []).map((p) => [`${p.containerPort}/${p.protocol}`, {}]);
  const extraBindings: [string, { HostPort: string }[]][] = (s.extraPorts ?? []).map((p) => [`${p.containerPort}/${p.protocol}`, [{ HostPort: String(p.hostPort) }]]);
  const extraEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(s.advanced.extraEnv ?? {})) {
    if (/^[A-Z_][A-Z0-9_]*$/.test(k)) extraEnv[k] = String(v);
  }
  const opts = { ...defaultGameOptions(s.type, s.name), ...(s.gameOptions ?? {}) };

  switch (s.type) {
    case "PUMPKIN":
      return {
        image: s.advanced.javaImageTag?.trim() ? `ghcr.io/pumpkin-mc/pumpkin:${s.advanced.javaImageTag.trim()}` : PUMPKIN_IMAGE,
        user: `${MC_UID}:${MC_GID}`,
        env: { TZ: process.env.TZ ?? "UTC", ...extraEnv },
        binds: [`${hostDir}:/pumpkin`],
        exposedPorts: Object.fromEntries([["25565/tcp", {}], ...extraExposed]),
        portBindings: Object.fromEntries([["25565/tcp", [{ HostPort: String(s.port) }]], ...extraBindings]),
        stopTimeout: 30,
        prepare: () => writePumpkinConfig(dir, s, 25565),
      };

    case "VALHEIM": {
      const pass = String(opts.password || "valheim");
      const safePass = pass.length >= 5 ? pass : `${pass}12345`.slice(0, 5);
      const args: string[] = [];
      if (opts.crossplay) args.push("-crossplay");
      return {
        image: VALHEIM_IMAGE,
        env: {
          SERVER_NAME: s.name,
          WORLD_NAME: String(opts.worldName || "Dedicated"),
          SERVER_PASS: safePass,
          SERVER_PORT: String(s.port),
          SERVER_PUBLIC: opts.public ? "true" : "false",
          BEPINEX: opts.bepinex ? "true" : "false",
          ...(args.length ? { SERVER_ARGS: args.join(" ") } : {}),
          TZ: process.env.TZ ?? "UTC",
          ...extraEnv,
        },
        binds: [`${hostDir}/config:/config`, `${hostDir}/data:/opt/valheim`],
        exposedPorts: Object.fromEntries([
          [`${s.port}/udp`, {}],
          [`${s.port + 1}/udp`, {}],
          ...extraExposed,
        ]),
        portBindings: Object.fromEntries([
          [`${s.port}/udp`, [{ HostPort: String(s.port) }]],
          [`${s.port + 1}/udp`, [{ HostPort: String(s.port + 1) }]],
          ...extraBindings,
        ]),
        capAdd: ["SYS_NICE"],
        stopTimeout: 120,
        prepare: async () => {
          await fsp.mkdir(path.join(dir, "config"), { recursive: true });
          await fsp.mkdir(path.join(dir, "data"), { recursive: true });
        },
      };
    }

    case "FACTORIO":
      return {
        image: FACTORIO_IMAGE,
        env: {
          PORT: "34197",
          SAVE_NAME: String(opts.saveName || "world"),
          GENERATE_NEW_SAVE: "true",
          LOAD_LATEST_SAVE: "true",
          UPDATE_MODS_ON_START: "true",
          TZ: process.env.TZ ?? "UTC",
          ...extraEnv,
        },
        binds: [`${hostDir}:/factorio`],
        exposedPorts: Object.fromEntries([["34197/udp", {}], ...extraExposed]),
        portBindings: Object.fromEntries([["34197/udp", [{ HostPort: String(s.port) }]], ...extraBindings]),
        stopTimeout: 60,
        prepare: async () => {
          await fsp.mkdir(dir, { recursive: true });
          // factoriotools/factorio runs as UID 845 inside the container.
          await fsp.chmod(dir, 0o777).catch(() => {});
        },
      };

    case "PALWORLD":
      return {
        image: PALWORLD_IMAGE,
        env: {
          PUID: String(MC_UID),
          PGID: String(MC_GID),
          PORT: "8211",
          PLAYERS: String(s.properties.maxPlayers || 16),
          SERVER_NAME: s.name,
          SERVER_DESCRIPTION: s.note || s.properties.motd || s.name,
          SERVER_PASSWORD: String(opts.password ?? ""),
          ADMIN_PASSWORD: String(opts.adminPassword || "admin"),
          COMMUNITY: opts.community ? "true" : "false",
          MULTITHREADING: "true",
          RCON_ENABLED: "true",
          RCON_PORT: "25575",
          TZ: process.env.TZ ?? "UTC",
          ...extraEnv,
        },
        binds: [`${hostDir}:/palworld`],
        exposedPorts: Object.fromEntries([["8211/udp", {}], ...extraExposed]),
        portBindings: Object.fromEntries([["8211/udp", [{ HostPort: String(s.port) }]], ...extraBindings]),
        stopTimeout: 90,
      };

    case "TERRARIA":
      return {
        image: TERRARIA_IMAGE,
        env: {
          WORLD_FILENAME: `${String(opts.worldName || "world")}.wld`,
          WORLD_NAME: String(opts.worldName || "world"),
          AUTOCREATE: String(opts.worldSize || 2),
          DIFFICULTY: String(opts.difficulty ?? 0),
          MAXPLAYERS: String(s.properties.maxPlayers || 16),
          ...(opts.password ? { PASSWORD: String(opts.password) } : {}),
          TZ: process.env.TZ ?? "UTC",
          ...extraEnv,
        },
        binds: [`${hostDir}:/root/.local/share/Terraria/Worlds`],
        exposedPorts: Object.fromEntries([["7777/tcp", {}], ...extraExposed]),
        portBindings: Object.fromEntries([["7777/tcp", [{ HostPort: String(s.port) }]], ...extraBindings]),
        stopTimeout: 60,
      };

    default:
      return {
        image: `${MC_IMAGE}:${imageTag(s)}`,
        env: containerEnv(s),
        binds: [`${hostDir}:/data`],
        exposedPorts: Object.fromEntries([["25565/tcp", {}], ...extraExposed]),
        portBindings: Object.fromEntries([["25565/tcp", [{ HostPort: String(s.port) }]], ...extraBindings]),
        stopTimeout: 90,
      };
  }
}
