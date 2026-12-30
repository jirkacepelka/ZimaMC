import type { GameId, ServerType } from "./api";

export const GAMES: {
  id: GameId;
  defaultType: ServerType;
  protocol: "tcp" | "udp";
  defaultPort: number;
  nativeReady: boolean;
  defaultPlayers: number;
}[] = [
  { id: "minecraft", defaultType: "PAPER", protocol: "tcp", defaultPort: 25565, nativeReady: true, defaultPlayers: 10 },
  { id: "valheim", defaultType: "VALHEIM", protocol: "udp", defaultPort: 2456, nativeReady: false, defaultPlayers: 10 },
  { id: "factorio", defaultType: "FACTORIO", protocol: "udp", defaultPort: 34197, nativeReady: false, defaultPlayers: 16 },
  { id: "palworld", defaultType: "PALWORLD", protocol: "udp", defaultPort: 8211, nativeReady: false, defaultPlayers: 16 },
  { id: "terraria", defaultType: "TERRARIA", protocol: "tcp", defaultPort: 7777, nativeReady: false, defaultPlayers: 16 },
];

export const ACCENTS = [
  { id: "blue", color: "#2F81F7" },
  { id: "emerald", color: "#10B981" },
  { id: "amber", color: "#F59E0B" },
  { id: "rose", color: "#F43F5E" },
  { id: "violet", color: "#8B5CF6" },
  { id: "cyan", color: "#06B6D4" },
] as const;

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
    default:
      return { small: 2048, medium: 4096, large: 8192 };
  }
}

export function minMemoryForType(type: ServerType) {
  switch (type) {
    case "PUMPKIN":
      return 256;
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
      return memoryMB + 512;
    case "FACTORIO":
    case "TERRARIA":
      return memoryMB + 256;
    case "PALWORLD":
      return memoryMB + 1024;
    default:
      return memoryMB + Math.max(512, Math.round(memoryMB * 0.25));
  }
}

export function GameIcon({ game, type, size = 22 }: { game?: GameId; type?: ServerType; size?: number }) {
  const g = game ?? (type ? gameOf(type) : "minecraft");
  if (type === "PUMPKIN") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="4" y="6" width="16" height="14" rx="5" fill="#F97316" />
        <path d="M12 6C12 4.2 13 3 14.5 2.5" stroke="#4ADE80" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M13 9.5L9.5 14H12.5L11 17.5L14.5 13H11.5L13 9.5Z" fill="#FFF7ED" />
      </svg>
    );
  }
  switch (g) {
    case "valheim":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 2.5L19.5 5.8V12.2C19.5 16.7 16.3 20.1 12 21.5C7.7 20.1 4.5 16.7 4.5 12.2V5.8L12 2.5Z" fill="#0EA5E9" fillOpacity="0.22" stroke="#38BDF8" strokeWidth="1.8" />
          <path d="M8.5 8.5L12 16.5L15.5 8.5" stroke="#E0F2FE" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "factorio":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="4" stroke="#F59E0B" strokeWidth="2.2" />
          <path
            d="M12 3V5.5M12 18.5V21M3 12H5.5M18.5 12H21M5.6 5.6L7.4 7.4M16.6 16.6L18.4 18.4M18.4 5.6L16.6 7.4M7.4 16.6L5.6 18.4"
            stroke="#FBBF24"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "palworld":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" fill="#3B82F6" fillOpacity="0.2" stroke="#60A5FA" strokeWidth="1.8" />
          <path d="M3.8 12H20.2" stroke="#93C5FD" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="3" fill="#EFF6FF" stroke="#2563EB" strokeWidth="1.8" />
        </svg>
      );
    case "terraria":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 3C8.5 3 6 5.5 6 8.5C6 10.6 7.2 12.4 9 13.3V20H15V13.3C16.8 12.4 18 10.6 18 8.5C18 5.5 15.5 3 12 3Z" fill="#22C55E" fillOpacity="0.24" stroke="#4ADE80" strokeWidth="1.8" />
          <path d="M12 13V20" stroke="#A16207" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 3L20 7.5V16.5L12 21L4 16.5V7.5L12 3Z" fill="#79553A" stroke="#52A535" strokeWidth="1.6" />
          <path d="M4 7.5L12 12L20 7.5L12 3L4 7.5Z" fill="#52A535" />
        </svg>
      );
  }
}
