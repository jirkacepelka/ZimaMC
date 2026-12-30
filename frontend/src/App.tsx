import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Navigate, Route, Routes } from "react-router-dom";
import { formatBytes, formatMB, get, post, put, type ColorSchemePref, type SystemInfo, type ThemeId } from "./api";
import { languages, setLanguage } from "./i18n";
import { applyTheme, initThemeSync } from "./theme";
import Dashboard from "./pages/Dashboard";
import GlobalSettings from "./pages/GlobalSettings";
import { Login, Setup } from "./pages/Auth";
import NewServer from "./pages/NewServer";
import ServerPage from "./pages/ServerPage";
import { AppContext } from "./ui";

type Phase = "loading" | "setup" | "login" | "limits" | "ready" | "error";

/** Signature ZimaOS circular donut gauge for CPU / RAM. */
function DonutGauge({ pct, label, sub }: { pct: number; label: string; sub: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const r = 24;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  const cls = clamped > 90 ? " bad" : clamped > 75 ? " warn" : "";
  return (
    <div className="donut">
      <div className="donut-ring">
        <svg width="60" height="60" viewBox="0 0 60 60" aria-hidden="true">
          <circle className="donut-track" cx="30" cy="30" r={r} strokeWidth="5" fill="none" />
          <circle
            className={`donut-fill${cls}`}
            cx="30"
            cy="30"
            r={r}
            strokeWidth="5"
            fill="none"
            strokeDasharray={c}
            strokeDashoffset={offset}
            strokeLinecap="round"
            transform="rotate(-90 30 30)"
          />
        </svg>
        <span className="donut-val num">{clamped}%</span>
      </div>
      <strong className="donut-label">{label}</strong>
      <span className="donut-sub num">{sub}</span>
    </div>
  );
}

export default function App() {
  const { t, i18n } = useTranslation();
  const [phase, setPhase] = useState<Phase>("loading");
  const [system, setSystem] = useState<SystemInfo | null>(null);

  const reloadSystem = useCallback(async () => {
    setSystem(await get<SystemInfo>("/api/system"));
  }, []);

  const boot = useCallback(async () => {
    try {
      const s = await get<{ setUp: boolean; loggedIn: boolean; language: string; theme?: ThemeId; colorScheme?: ColorSchemePref }>("/api/status");
      if (s.theme) applyTheme(s.theme, s.colorScheme ?? "system");
      if (!s.setUp) return setPhase("setup");
      if (!s.loggedIn) return setPhase("login");
      await reloadSystem();
      setPhase("ready");
    } catch {
      setPhase("error");
    }
  }, [reloadSystem]);

  useEffect(() => initThemeSync(), []);

  useEffect(() => {
    void boot();
    const onLogout = () => setPhase("login");
    window.addEventListener("zimamc:logout", onLogout);
    return () => window.removeEventListener("zimamc:logout", onLogout);
  }, [boot]);

  useEffect(() => {
    const lang = system?.settings.language;
    if (lang && lang !== i18n.language && languages.some((l) => l.code === lang)) setLanguage(lang);
    if (system?.settings.theme) applyTheme(system.settings.theme, system.settings.colorScheme ?? "system");
  }, [system?.settings.language, system?.settings.theme, system?.settings.colorScheme, i18n.language]);

  if (phase === "loading") return <div className="auth" />;
  if (phase === "error")
    return (
      <div className="auth">
        <div className="panel">
          <h2>{t("app.unreachableTitle")}</h2>
          <p>{t("app.unreachable")}</p>
          <button className="btn" onClick={() => void boot()}>
            {t("common.retry")}
          </button>
        </div>
      </div>
    );
  if (phase === "setup") return <Setup onDone={() => reloadSystem().then(() => setPhase("limits"))} />;
  if (phase === "login") return <Login onDone={() => void boot()} />;
  if (phase === "limits" && system) return <Setup key="limits" limitsOnly system={system} onDone={() => reloadSystem().then(() => setPhase("ready"))} />;

  const advanced = Boolean(system?.settings.showAdvanced);
  const usage = system?.usage;
  const memMax = usage ? usage.limits.memoryMB || system!.host.memoryMB : 1;
  const memPct = usage ? (usage.used.memoryMB / Math.max(1, memMax)) * 100 : 0;
  const cpuMax = usage ? (usage.limits.cpus || system!.host.cpus) * 100 : 100;
  const cpuPct = usage ? (usage.used.cpuPercent / Math.max(1, cpuMax)) * 100 : 0;

  return (
    <AppContext.Provider value={{ system, reloadSystem, advanced }}>
      <div className="shell">
        <aside className="nav">
          <div className="nav-brand">
            <Link to="/" className="logo">
              <span className="logo-mark" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
                  <path d="M12 3L20 7.5V16.5L12 21L4 16.5V7.5L12 3Z" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
                  <path d="M4 7.5L12 12L20 7.5M12 12V21" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                </svg>
              </span>
              ZimaMC
            </Link>
            {system?.version && <span className="nav-version">v{system.version}</span>}
          </div>

          <nav className="tabs">
            <NavLink to="/" end className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="4" width="18" height="6" rx="2" />
                <rect x="3" y="14" width="18" height="6" rx="2" />
                <circle cx="7" cy="7" r="1" fill="currentColor" />
                <circle cx="7" cy="17" r="1" fill="currentColor" />
              </svg>
              {t("nav.servers")}
            </NavLink>
            <NavLink to="/new" className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v8M8 12h8" strokeLinecap="round" />
              </svg>
              {t("nav.newServer")}
            </NavLink>
            <NavLink to="/settings" className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
              </svg>
              {t("nav.settings")}
            </NavLink>
          </nav>

          {usage && (
            <div className="sys-widget">
              <div className="sys-widget-title">{t("dashboard.systemStatus")}</div>
              <div className="donut-row">
                <DonutGauge pct={memPct} label="RAM" sub={`${formatMB(usage.used.memoryMB)} / ${usage.limits.memoryMB ? formatMB(usage.limits.memoryMB) : formatMB(system!.host.memoryMB)}`} />
                <DonutGauge pct={cpuPct} label="CPU" sub={`${Math.round(usage.used.cpuPercent)}%`} />
              </div>
              <div className="sys-disk">
                <span className="muted">{t("dashboard.disk")}</span>
                <strong className="num">{formatBytes(usage.diskBytes)}</strong>
              </div>
            </div>
          )}

          <div className="spacer" />

          <div className="nav-controls">
            <label className="check" title={t("nav.advancedHint")}>
              <input
                type="checkbox"
                checked={advanced}
                onChange={async (e) => {
                  await put("/api/settings", { showAdvanced: e.target.checked });
                  await reloadSystem();
                }}
              />
              <span>{t("nav.advanced")}</span>
            </label>
            <div className="nav-footer-row">
              <select
                className="nav-select"
                aria-label={t("nav.language")}
                value={i18n.language}
                onChange={async (e) => {
                  setLanguage(e.target.value);
                  await put("/api/settings", { language: e.target.value }).catch(() => {});
                }}
              >
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.name}
                  </option>
                ))}
              </select>
              <button
                className="link"
                onClick={async () => {
                  await post("/api/logout").catch(() => {});
                  setPhase("login");
                }}
              >
                {t("nav.logout")}
              </button>
            </div>
          </div>
        </aside>

        <div className="shell-main">
          <div className="shell-canvas">
            <div className="grass" aria-hidden="true" />
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/new" element={<NewServer />} />
              <Route path="/servers/:id/*" element={<ServerPage />} />
              <Route path="/settings" element={<GlobalSettings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </div>
      </div>
    </AppContext.Provider>
  );
}
