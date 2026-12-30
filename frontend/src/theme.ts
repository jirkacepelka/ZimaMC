import type { ColorSchemePref, ThemeId } from "./api";

export const THEMES: { id: ThemeId; supportsLight: boolean; preview: { bg: string; sidebar: string; panel: string; accent: string } }[] = [
  { id: "zimaos", supportsLight: true, preview: { bg: "#09090B", sidebar: "#101012", panel: "#151517", accent: "#FAFAFA" } },
  { id: "minecraft", supportsLight: false, preview: { bg: "#121212", sidebar: "#000000", panel: "#1E1E1F", accent: "#52A535" } },
  { id: "nordic", supportsLight: false, preview: { bg: "#FFFFFF", sidebar: "#F5F5F4", panel: "#F5F5F4", accent: "#E11D48" } },
  { id: "obsidian", supportsLight: false, preview: { bg: "#09090B", sidebar: "#000000", panel: "#18181B", accent: "#F97316" } },
];

export type Appearance = { theme: ThemeId; colorScheme: ColorSchemePref };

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
  const resolvedScheme = theme === "zimaos" ? colorScheme : theme === "nordic" ? "light" : "dark";
  document.documentElement.dataset.scheme = resolvedScheme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const metaVal = resolvedScheme === "system" ? "light dark" : resolvedScheme;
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
