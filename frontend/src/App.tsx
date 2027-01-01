import { Activity, AlertTriangle, Bug, CirclePlus, Cpu, Globe, HardDrive, Lightbulb, LoaderCircle, LogOut, MemoryStick, Menu, Monitor, Server, Settings, SlidersHorizontal, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { formatBytes, formatMB, get, post, put, type ColorSchemePref, type SystemInfo, type ThemeId } from "./api";
import { languages, setLanguage } from "./i18n";
import { applyTheme, initThemeSync, type Appearance } from "./theme";
import Dashboard from "./pages/Dashboard";
import { Login, Setup } from "./pages/Auth";
import { AppContext, Brand, Meter, useAction } from "./ui";

const NewServer = lazy(() => import("./pages/NewServer"));
const ServerPage = lazy(() => import("./pages/ServerPage"));
const GlobalSettings = lazy(() => import("./pages/GlobalSettings"));

type Phase = "loading" | "setup" | "login" | "limits" | "ready" | "error";

function SystemUsage({ system }: { system: SystemInfo }) {
  const { t } = useTranslation();
  const { usage, host } = system;
  const memory = usage.limits.memoryMB || host.memoryMB;
  const cores = usage.limits.cpus || host.cpus;
  const hostMemPct = host.memoryPercent ?? 0;
  const hostLoadPct = host.loadPercent ?? 0;
  const critical = hostMemPct >= 90;
  const highLoad = critical || hostMemPct >= 80 || hostLoadPct >= 85;

  return (
    <section className="sys-widget">
      <h2><Activity size={16} />{t("dashboard.systemStatus")}</h2>
      {highLoad && (
        <div className={`notice ${critical ? "error" : "warn"}`} style={{ padding: "8px 10px", fontSize: 12 }}>
          <AlertTriangle size={14} style={{ flexShrink: 0 }} />
          <span>{t(critical ? "dashboard.highLoadCrit" : "dashboard.highLoadWarn", { ram: hostMemPct })}</span>
        </div>
      )}
      {host.usedMemoryMB !== undefined && (
        <div className="stack-sm">
          <div className="sys-row">
            <Monitor size={16} /> {t("dashboard.hostMemory")}
            <span className="num">{hostMemPct}% <span className="muted">({formatMB(host.usedMemoryMB)})</span></span>
          </div>
          <Meter label={t("dashboard.hostMemory")} value={host.usedMemoryMB} max={host.memoryMB} />
        </div>
      )}
      <div className="stack-sm" title={t("dashboard.reserved", { mem: formatMB(usage.reserved.memoryMB) })}>
        <div className="sys-row">
          <MemoryStick size={16} /> {t("dashboard.serversMemory")}
          <span className="num">{formatMB(usage.used.memoryMB)} <span className="muted">/ {formatMB(memory)}</span></span>
        </div>
        <Meter label={t("dashboard.memory")} value={usage.used.memoryMB} max={memory} reserve={usage.reserved.memoryMB} />
      </div>
      <div className="stack-sm" title={t("dashboard.cpu", { cores, total: host.cpus })}>
        <div className="sys-row">
          <Cpu size={16} /> CPU
          <span className="num">{Math.round(usage.used.cpuPercent / cores)}%</span>
        </div>
        <Meter label="CPU" value={usage.used.cpuPercent} max={cores * 100} />
      </div>
      <div className="sys-row" title={t("dashboard.diskHint")}>
        <HardDrive size={16} /> {t("dashboard.diskShort")}
        <span className="num">{formatBytes(usage.diskBytes)}</span>
      </div>
      {system.zimamcMemoryMB !== undefined && (
        <div className="sys-row muted" style={{ fontSize: 12 }}>
          <span>{t("dashboard.zimamcMemory")}</span>
          <span className="num">{system.zimamcMemoryMB} MB</span>
        </div>
      )}
      {system.docker && system.platform === "win32" && (
        <p className="host-tip">
          <Monitor size={15} />
          {t(system.runtime === "native" ? "windows.stayOnApp" : "windows.stayOn")}
        </p>
      )}
    </section>
  );
}

export default function App() {
  const { t, i18n } = useTranslation();
  const [phase, setPhase] = useState<Phase>("loading");
  const [system, setSystem] = useState<SystemInfo | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  const [save] = useAction();
  const [pending, setPending] = useState<Appearance | null>(null);
  const writes = useRef(Promise.resolve());
  const request = useRef(0);
  const applied = useRef(0);

  const reloadSystem = useCallback(async () => {
    const id = ++request.current;
    const info = await get<SystemInfo>("/api/system");
    if (id > applied.current) {
      applied.current = id;
      setSystem(info);
    }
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

  const theme = pending?.theme ?? system?.settings.theme ?? "zimaos";
  const colorScheme = pending?.colorScheme ?? system?.settings.colorScheme ?? "system";
  useLayoutEffect(() => {
    if (phase === "ready" || phase === "limits") applyTheme(theme, colorScheme);
  }, [theme, colorScheme, phase]);

  // Keep the latest preview visible while earlier writes finish in order.
  const changeAppearance = (next: Appearance) => {
    setPending(next);
    writes.current = writes.current.then(async () => {
      await save(async () => {
        await put("/api/settings", next);
        await reloadSystem();
      });
      setPending(current => current === next ? null : current);
    });
  };

  useEffect(() => {
    const lang = system?.settings.language;
    if (lang && languages.some((l) => l.code === lang)) setLanguage(lang);
  }, [system?.settings.language]);

  useEffect(() => {
    setMenuOpen(false);
    window.scrollTo(0, 0);
  }, [pathname]);

  if (phase === "loading" || (phase === "ready" && !system))
    return (
      <div className="auth">
        <div className="row muted" role="status" style={{ gap: 10 }}>
          <LoaderCircle className="spin" size={18} />
          <span>{t("app.connecting")}</span>
        </div>
      </div>
    );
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
  return (
    <AppContext.Provider value={{ system, reloadSystem, advanced }}>
      <div className="shell">
        <aside className={`nav${menuOpen ? " expanded" : ""}`}>
          <div className="nav-brand">
            <Link to="/" onClick={() => setMenuOpen(false)}><Brand /></Link>
            {system?.version && <span className="nav-version">v{system.version}</span>}
            <button className="menu-toggle btn stone" aria-label={t("nav.menu")} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
              {menuOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
          </div>
          <nav className="tabs" onClick={() => setMenuOpen(false)}>
            <NavLink to="/" end className={`tab${pathname.startsWith("/servers/") ? " active" : ""}`}>
              <Server size={17} />{t("nav.servers")}
            </NavLink>
            <NavLink to="/new" className="tab">
              <CirclePlus size={17} />{t("nav.newServer")}
            </NavLink>
            <NavLink to="/settings" className="tab">
              <Settings size={17} />{t("nav.settings")}
            </NavLink>
          </nav>
          {system && <SystemUsage system={system} />}
          <div className="spacer" />
          <div className="nav-controls">
            <div className="nav-footer-row" style={{ justifyContent: "space-between", paddingBottom: 2 }}>
              <a
                className="link"
                href="https://github.com/jirkacepelka/ZimaMC/issues/new?template=feature_request.yml"
                target="_blank"
                rel="noreferrer"
                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
              >
                <Lightbulb size={14} />{t("nav.requestFeature")}
              </a>
              <a
                className="link"
                href="https://github.com/jirkacepelka/ZimaMC/issues/new?template=bug_report.yml"
                target="_blank"
                rel="noreferrer"
                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
              >
                <Bug size={14} />{t("nav.reportBug")}
              </a>
            </div>
            <label className="check" title={t("nav.advancedHint")}>
              <SlidersHorizontal size={16} />
              <span>{t("nav.advanced")}</span>
              <input
                role="switch"
                type="checkbox"
                checked={advanced}
                onChange={async (e) => {
                  const showAdvanced = e.target.checked;
                  await save(async () => {
                    await put("/api/settings", { showAdvanced });
                    await reloadSystem();
                  });
                }}
              />
            </label>
            <div className="nav-footer-row">
              <Globe size={16} />
              <select
                className="nav-select"
                aria-label={t("nav.language")}
                value={i18n.language}
                onChange={async (e) => {
                  const language = e.target.value;
                  setLanguage(language);
                  await save(async () => {
                    await put("/api/settings", { language });
                    await reloadSystem();
                  });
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
                <LogOut size={15} />{t("nav.logout")}
              </button>
            </div>
          </div>
        </aside>

        <div className="shell-main">
          <div className="shell-canvas">
            <div className="grass" aria-hidden="true" />
            <Suspense fallback={<main className="loading-text">{t("common.loading")}</main>}>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/new" element={<NewServer />} />
                <Route path="/servers/:id/*" element={<ServerPage />} />
                <Route path="/settings" element={<GlobalSettings theme={theme} colorScheme={colorScheme} onAppearanceChange={changeAppearance} />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </div>
        </div>
      </div>
    </AppContext.Provider>
  );
}
