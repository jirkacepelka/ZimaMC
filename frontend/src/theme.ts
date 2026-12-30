import type { ColorSchemePref, ThemeId } from "./api";

export const THEMES: { id: ThemeId; supportsLight: boolean; preview: { bg: string; sidebar: string; panel: string; accent: string } }[] = [
  { id: "zimaos", supportsLight: true, preview: { bg: "#0F1012", sidebar: "#15171B", panel: "#1B1D22", accent: "#0066FF" } },
  { id: "minecraft", supportsLight: false, preview: { bg: "#121212", sidebar: "#000000", panel: "#1E1E1F", accent: "#52A535" } },
  { id: "nordic", supportsLight: false, preview: { bg: "#F6F5F2", sidebar: "#EFECE6", panel: "#FFFFFF", accent: "#1D4ED8" } },
  { id: "obsidian", supportsLight: false, preview: { bg: "#0A0A0A", sidebar: "#0F0F0F", panel: "#141414", accent: "#FF5500" } },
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
  const metaVal =
    theme === "zimaos"
      ? colorScheme === "system"
        ? "light dark"
        : colorScheme
      : theme === "nordic"
        ? "light"
        : "dark";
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
