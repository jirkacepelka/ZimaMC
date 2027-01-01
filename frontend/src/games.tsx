import { useTranslation } from "react-i18next";
import { Box, Cog, Flame, Gamepad2, MountainSnow, Sprout, Swords, Trees } from "lucide-react";
import minecraft from "./art/minecraft.webp";
import pumpkin from "./art/pumpkin.webp";
import bedrock from "./art/bedrock.jpg";
import valheim from "./art/valheim.webp";
import factorio from "./art/factorio.webp";
import palworld from "./art/palworld.webp";
import terraria from "./art/terraria.webp";
import vintagestory from "./art/vintagestory.jpg";
import type { GameId, Server, ServerType } from "./api";

export const GAMES: {
  id: GameId;
  defaultType: ServerType;
  protocol: "tcp" | "udp";
  defaultPort: number;
  nativeReady: boolean;
  defaultPlayers: number;
}[] = [
  { id: "minecraft", defaultType: "PAPER", protocol: "tcp", defaultPort: 25565, nativeReady: true, defaultPlayers: 10 },
  { id: "bedrock", defaultType: "BEDROCK", protocol: "udp", defaultPort: 19132, nativeReady: false, defaultPlayers: 10 },
  { id: "valheim", defaultType: "VALHEIM", protocol: "udp", defaultPort: 2456, nativeReady: true, defaultPlayers: 10 },
  { id: "vintagestory", defaultType: "VINTAGESTORY", protocol: "tcp", defaultPort: 42420, nativeReady: false, defaultPlayers: 16 },
  { id: "factorio", defaultType: "FACTORIO", protocol: "udp", defaultPort: 34197, nativeReady: false, defaultPlayers: 16 },
  { id: "palworld", defaultType: "PALWORLD", protocol: "udp", defaultPort: 8211, nativeReady: true, defaultPlayers: 16 },
  { id: "terraria", defaultType: "TERRARIA", protocol: "tcp", defaultPort: 7777, nativeReady: true, defaultPlayers: 16 },
];

export const ACCENTS = [
  { id: "blue", color: "#0066FF" },
  { id: "emerald", color: "#16A34A" },
  { id: "amber", color: "#D97706" },
  { id: "rose", color: "#E11D48" },
  { id: "violet", color: "#7C3AED" },
  { id: "cyan", color: "#0891B2" },
] as const;

export function accentColor(id?: string) {
  return ACCENTS.find((a) => a.id === id)?.color;
}

export function gameOf(type: ServerType): GameId {
  switch (type) {
    case "BEDROCK":
      return "bedrock";
    case "VALHEIM":
      return "valheim";
    case "FACTORIO":
      return "factorio";
    case "PALWORLD":
      return "palworld";
    case "TERRARIA":
      return "terraria";
    case "VINTAGESTORY":
      return "vintagestory";
    default:
      return "minecraft";
  }
}

export const isMinecraft = (type: ServerType) => gameOf(type) === "minecraft";
export const isJavaMinecraft = (type: ServerType) => isMinecraft(type) && type !== "PUMPKIN";
export const isRustMinecraft = (type: ServerType) => type === "PUMPKIN";
export const supportsModrinth = (type: ServerType) => type === "PAPER" || type === "FOLIA" || type === "FABRIC" || type === "FORGE";

export function sizesForType(type: ServerType): { small: number; medium: number; large: number } {
  switch (type) {
    case "PUMPKIN":
      return { small: 512, medium: 1024, large: 2048 };
    case "VALHEIM":
      return { small: 2048, medium: 4096, large: 6144 };
    case "FACTORIO":
      return { small: 1024, medium: 2048, large: 4096 };
    case "PALWORLD":
      return { small: 6144, medium: 8192, large: 16384 };
    case "TERRARIA":
      return { small: 512, medium: 1024, large: 2048 };
    case "BEDROCK":
      return { small: 512, medium: 1024, large: 2048 };
    case "VINTAGESTORY":
      return { small: 1536, medium: 2048, large: 4096 };
    default:
      return { small: 2048, medium: 4096, large: 8192 };
  }
}

export function minMemoryForType(type: ServerType) {
  switch (type) {
    case "PUMPKIN":
    case "BEDROCK":
      return 256;
    case "VINTAGESTORY":
      return 1024;
    case "VALHEIM":
      return 2048;
    case "PALWORLD":
      return 4096;
    default:
      return 512;
  }
}

export function overheadForType(type: ServerType, memoryMB: number) {
  switch (type) {
    case "PUMPKIN":
      return memoryMB + 128;
    case "VALHEIM":
    case "VINTAGESTORY":
      return memoryMB + 512;
    case "FACTORIO":
    case "TERRARIA":
    case "BEDROCK":
      return memoryMB + 256;
    case "PALWORLD":
      return memoryMB + 1024;
    default:
      return memoryMB + Math.max(512, Math.round(memoryMB * 0.25));
  }
}

const scenes = {
  minecraft: { image: minecraft, icon: Box },
  pumpkin: { image: pumpkin, icon: Sprout },
  bedrock: { image: bedrock, icon: Gamepad2 },
  valheim: { image: valheim, icon: Swords },
  vintagestory: { image: vintagestory, icon: Flame },
  factorio: { image: factorio, icon: Cog },
  palworld: { image: palworld, icon: MountainSnow },
  terraria: { image: terraria, icon: Trees },
};

type GameProps = { game: GameId; type?: ServerType };

export function GameArt({ game, type }: GameProps) {
  const scene = scenes[type === "PUMPKIN" ? "pumpkin" : game];
  return <img className="game-art" src={scene.image} alt="" draggable={false} />;
}

export function GameIcon({ game, type, size = 16 }: GameProps & { size?: number }) {
  const Icon = scenes[type === "PUMPKIN" ? "pumpkin" : game].icon;
  return <Icon size={size} aria-hidden="true" />;
}

/** Keep game, engine and version together wherever the same server appears. */
export function ServerArtwork({ server }: { server: Server }) {
  const { t } = useTranslation();
  const { type, version } = server;
  const game = server.game ?? gameOf(type);
  return (
    <>
      <GameArt game={game} type={type} />
      <span className="game-caption">
        <GameIcon game={game} type={type} />
        <strong>{t(`games.${game}.name`)}</strong>
        <span>·</span>
        <span>{t(`types.${type}.name`)}{version && version !== "latest" ? ` ${version}` : ""}</span>
        {isRustMinecraft(type) && <span className="engine-tag">Rust</span>}
      </span>
    </>
  );
}
