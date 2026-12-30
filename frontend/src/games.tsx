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

/** Crisp ZimaOS-style squircle app icon for each game & engine. */
export function GameIcon({ game, type, size = 36 }: { game?: GameId; type?: ServerType; size?: number }) {
  const g = game ?? (type ? gameOf(type) : "minecraft");
  const r = Math.round(size * 0.24);
  if (type === "PUMPKIN") {
    return (
      <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" style={{ flex: "none", display: "block" }}>
        <rect width="40" height="40" rx={r} fill="#EA580C" />
        <rect x="9" y="13" width="22" height="17" rx="6" fill="#FFF7ED" fillOpacity="0.95" />
        <path d="M20 13C20 10.5 21.4 9 23.5 8.5" stroke="#BBF7D0" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M21.5 16.5L16.5 22.5H20.3L18.5 27L23.5 21H19.7L21.5 16.5Z" fill="#EA580C" />
      </svg>
    );
  }
  switch (g) {
    case "valheim":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" style={{ flex: "none", display: "block" }}>
          <rect width="40" height="40" rx={r} fill="#0F4C81" />
          <path d="M20 8L30 12.2V20.5C30 26.4 25.8 30.8 20 32.5C14.2 30.8 10 26.4 10 20.5V12.2L20 8Z" fill="#FFFFFF" fillOpacity="0.14" stroke="#E0F2FE" strokeWidth="2" />
          <path d="M15 15.5L20 26.5L25 15.5" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "factorio":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" style={{ flex: "none", display: "block" }}>
          <rect width="40" height="40" rx={r} fill="#B45309" />
          <circle cx="20" cy="20" r="5.5" stroke="#FEF3C7" strokeWidth="2.8" />
          <path
            d="M20 9V12.5M20 27.5V31M9 20H12.5M27.5 20H31M12.2 12.2L14.7 14.7M25.3 25.3L27.8 27.8M27.8 12.2L25.3 14.7M14.7 25.3L12.2 27.8"
            stroke="#FEF3C7"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </svg>
      );
    case "palworld":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" style={{ flex: "none", display: "block" }}>
          <rect width="40" height="40" rx={r} fill="#1D4ED8" />
          <circle cx="20" cy="20" r="10.5" stroke="#DBEAFE" strokeWidth="2.2" />
          <path d="M9.8 20H30.2" stroke="#DBEAFE" strokeWidth="2.2" />
          <circle cx="20" cy="20" r="3.6" fill="#FFFFFF" stroke="#1D4ED8" strokeWidth="1.6" />
        </svg>
      );
    case "terraria":
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" style={{ flex: "none", display: "block" }}>
          <rect width="40" height="40" rx={r} fill="#15803D" />
          <path d="M20 8.5C15.2 8.5 11.8 12 11.8 16.2C11.8 19.2 13.5 21.8 16 23V31H24V23C26.5 21.8 28.2 19.2 28.2 16.2C28.2 12 24.8 8.5 20 8.5Z" fill="#DCFCE7" />
          <path d="M20 22V31" stroke="#15803D" strokeWidth="2.8" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" style={{ flex: "none", display: "block" }}>
          <rect width="40" height="40" rx={r} fill="#2E6B24" />
          <path d="M20 9L30 14.5V25.5L20 31L10 25.5V14.5L20 9Z" fill="#7C5438" />
          <path d="M10 14.5L20 20L30 14.5L20 9L10 14.5Z" fill="#65B741" />
          <path d="M20 20V31L30 25.5V14.5L20 20Z" fill="#5D3E28" />
        </svg>
      );
  }
}
