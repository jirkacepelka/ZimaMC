import type { ColorSchemePref, ThemeId } from "./api";

export const THEMES: { id: ThemeId; supportsLight: boolean; preview: { bg: string; panel: string; accent: string; fg: string } }[] = [
  { id: "zimaos", supportsLight: true, preview: { bg: "#0E1117", panel: "#171C26", accent: "#0A84FF", fg: "#F3F6FC" } },
  { id: "minecraft", supportsLight: false, preview: { bg: "#121212", panel: "#1E1E1F", accent: "#52A535", fg: "#F2F2F2" } },
  { id: "nordic", supportsLight: false, preview: { bg: "#0B1220", panel: "#131E32", accent: "#38BDF8", fg: "#F0F6FC" } },
  { id: "obsidian", supportsLight: false, preview: { bg: "#060709", panel: "#111318", accent: "#10B981", fg: "#F4F4F5" } },
];

const THEME_KEY = "zimamc-theme";
const SCHEME_KEY = "zimamc-color-scheme";

export function getStoredTheme(): ThemeId {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "zimaos" || v === "minecraft" || v === "nordic" || v === "obsidian") return v;
  } catch {
    /* storage blocked */
  }
  return "zimaos";
}

export function getStoredColorScheme(): ColorSchemePref {
  try {
    const v = localStorage.getItem(SCHEME_KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    /* storage blocked */
  }
  return "system";
}

export function applyTheme(theme: ThemeId, colorScheme: ColorSchemePref = getStoredColorScheme()) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const metaVal = theme === "zimaos" ? (colorScheme === "system" ? "light dark" : colorScheme) : "dark";
  if (meta) meta.content = metaVal;
  try {
    localStorage.setItem(THEME_KEY, theme);
    if (colorScheme === "system") localStorage.removeItem(SCHEME_KEY);
    else localStorage.setItem(SCHEME_KEY, colorScheme);
  } catch {
    /* storage blocked */
  }
}

export function initThemeSync() {
  const sync = () => applyTheme(getStoredTheme(), getStoredColorScheme());
  sync();
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY || e.key === SCHEME_KEY) sync();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
