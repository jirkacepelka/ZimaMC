import { ArrowRight, MemoryStick, Network, Play, Plus, Search, Square, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { formatBytes, formatMB, type GameId, type Server } from "../api";
import { ServerActivity } from "../components/ServerActivity";
import { accentColor, GameArt, gameOf, isMinecraft, ServerArtwork } from "../games";
import { CopyAddress, Meter, StatusPill, useApp, useErrorText, usePoll } from "../ui";
import { inTransition, useServers } from "../useServers";

export function bestAddress(s: Server) {
  return s.address.domain ?? s.address.tunnel ?? s.address.public ?? s.address.lan;
}

export const isUp = (s: Server) => ["online", "starting", "downloading", "stopping"].includes(s.status);

export function ServerCard({ s, busy, onToggle }: { s: Server; busy: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const addr = bestAddress(s);
  const mc = isMinecraft(s.type);
  const dotColor = accentColor(s.accent);

  return (
    <article className="card">
      <Link to={`/servers/${s.id}`} className="card-cover" aria-label={s.name}>
        <ServerArtwork server={s} />
      </Link>
      <div className="card-body">
        <div className="card-title-row">
          <h2>
            {dotColor && <span className="accent-marker" style={{ background: dotColor }} aria-hidden="true" />}
            <Link to={`/servers/${s.id}`}>{s.name}</Link>
          </h2>
          <StatusPill status={s.status} />
        </div>
        {s.note && <p className="card-note">{s.note}</p>}
        {inTransition(s) ? <ServerActivity server={s} compact /> : <div className="card-stats">
          <div className="card-stat">
            {mc ? <Users size={15} /> : <Network size={15} />}
            {mc ? t("server.players") : t("server.port")}
            <strong className="num">
              {mc ? `${s.players.online} / ${s.properties.maxPlayers}` : `${s.port} ${(s.protocol ?? "udp").toUpperCase()}`}
            </strong>
          </div>
          <div className="card-stat">
            <MemoryStick size={16} />{s.stats ? t("server.memory") : t("dashboard.memoryLimit")}
            <strong className="num">
              {s.stats ? `${formatMB(s.stats.memoryMB)} / ${formatMB(s.containerMemoryMB)}` : formatMB(s.memoryMB)}
            </strong>
          </div>
          {s.stats && <Meter label={t("server.memory")} value={s.stats.memoryMB} max={s.containerMemoryMB} />}
        </div>}
        {addr && <CopyAddress value={addr} />}
      </div>
      <div className="card-actions">
        <Link className="btn stone" to={`/servers/${s.id}`}>
          {t("server.manage")} <ArrowRight size={15} />
        </Link>
        {isUp(s) ? (
          <button
            className="btn danger"
            disabled={busy || s.status === "stopping" || s.status === "downloading"}
            onClick={onToggle}
          >
            <Square size={13} fill="currentColor" />{t("server.stop")}
          </button>
        ) : (
          <button
            className="btn"
            disabled={busy}
            onClick={onToggle}
          >
            <Play size={14} fill="currentColor" />{t("server.start")}
          </button>
        )}
      </div>
    </article>
  );
}

export default function Dashboard() {
  const { t } = useTranslation();
  const { system, reloadSystem } = useApp();
  const { servers, pending, perform, error } = useServers();
  const errorText = useErrorText();
  const [search, setSearch] = useState("");
  const [gameFilter, setGameFilter] = useState<GameId | "all">("all");
  const [onlyRunning, setOnlyRunning] = useState(false);

  usePoll(() => reloadSystem().catch(() => {}), 6000);

  const usage = system?.usage;
  const hostMemPct = system?.host.memoryPercent ?? 0;
  const hostLoadPct = system?.host.loadPercent ?? 0;
  const hostCritical = hostMemPct >= 90;
  const hostHighLoad = hostCritical || hostMemPct >= 80 || hostLoadPct >= 85;
  const running = servers?.filter(isUp).length ?? 0;

  const presentGames = servers
    ? ([...new Set(servers.map((s) => s.game ?? gameOf(s.type)))] as GameId[])
    : [];

  const filtered = (servers ?? []).filter((s) => {
    const g = s.game ?? gameOf(s.type);
    if (gameFilter !== "all" && g !== gameFilter) return false;
    if (onlyRunning && !isUp(s)) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${s.name} ${s.note ?? ""} ${s.type} ${s.type === "PUMPKIN" ? "rust" : ""} ${g} ${t(`games.${g}.name`)} ${t(`types.${s.type}.name`)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <main className="dashboard">
      {system && !system.docker && (
        <div className="notice error">
          {t("errors.docker_unavailable")}
          {system.platform === "win32" && (
            <>
              {" "}
              <a href="https://www.docker.com/products/docker-desktop/" target="_blank" rel="noreferrer">
                {t("windows.getDocker")}
              </a>
            </>
          )}
        </div>
      )}
      {hostHighLoad && (
        <div className={`notice ${hostCritical ? "error" : "warn"}`} role="status">
          {t(hostCritical ? "dashboard.highLoadCrit" : "dashboard.highLoadWarn", { ram: hostMemPct })}
        </div>
      )}
      <div className="page-head">
        <div>
          <h1>{t("dashboard.title")}</h1>
          {servers && servers.length > 0 && (
            <p className="running-count"><span className={running ? "signal live" : "signal"} />{t("dashboard.running", { running, total: servers.length })}</p>
          )}
        </div>
        <div className="spacer" />
        {servers?.length !== 0 && (
          <Link to="/new" className="btn big">
            <Plus size={17} />{t("dashboard.create")}
          </Link>
        )}
      </div>

      {/* Compact hosts use an expandable summary in place of the sidebar. */}
      {usage && (
        <details className="usage">
          <summary>{t("dashboard.systemStatus")}</summary>
          <div className="usage-grid">
            <div className="usage-card">
              <div className="row">
                <span className="muted">{t("dashboard.memory")}</span>
                <div className="spacer" />
                <b>
                  {formatMB(usage.used.memoryMB)} / {usage.limits.memoryMB ? formatMB(usage.limits.memoryMB) : "∞"}
                </b>
              </div>
              <Meter label={t("dashboard.memory")} value={usage.used.memoryMB} max={usage.limits.memoryMB || system!.host.memoryMB} reserve={usage.reserved.memoryMB} />
              <span className="hint">{t("dashboard.reserved", { mem: formatMB(usage.reserved.memoryMB) })}</span>
            </div>
            <div className="usage-card">
              <div className="row">
                <span className="muted">{t("dashboard.cpu", { cores: usage.limits.cpus || system!.host.cpus, total: system!.host.cpus })}</span>
                <div className="spacer" />
                <b>{Math.round(usage.used.cpuPercent)} %</b>
              </div>
              <Meter label="CPU" value={usage.used.cpuPercent} max={(usage.limits.cpus || system!.host.cpus) * 100} />
              <span className="hint">{t("dashboard.cpuHint")}</span>
            </div>
            <div className="usage-card">
              <div className="row">
                <span className="muted">{t("dashboard.disk")}</span>
                <div className="spacer" />
                <b>{formatBytes(usage.diskBytes)}</b>
              </div>
              <span className="hint">{t("dashboard.diskHint")}</span>
            </div>
          </div>
          {system?.docker && system.platform === "win32" && (
            <p className="hint">{t(system.runtime === "native" ? "windows.stayOnApp" : "windows.stayOn")}</p>
          )}
        </details>
      )}

      {servers && servers.length > 1 && (
        <div className="toolbar">
          <label className="search-box">
            <Search size={16} />
            <input
              type="search"
              aria-label={t("dashboard.searchPlaceholder")}
              title={t("dashboard.searchPlaceholder")}
              placeholder={t("dashboard.searchShort")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {presentGames.length > 1 && (
            <div className="segmented" role="group" aria-label={t("server.game")}>
              <button type="button" aria-pressed={gameFilter === "all"} onClick={() => setGameFilter("all")}>
                {t("dashboard.filterAll")} <span>{servers.length}</span>
              </button>
              {presentGames.map((g) => (
                <button key={g} type="button" aria-pressed={gameFilter === g} onClick={() => setGameFilter(g)}>
                  {t(`games.${g}.name`)}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="btn stone running-toggle" aria-pressed={onlyRunning} onClick={() => setOnlyRunning(v => !v)}>
            <span className="signal live" />{t("dashboard.filterRunning")} ({running})
          </button>
        </div>
      )}

      {error && <div className="notice error" role="alert">{errorText(error)} {t("activity.retrying")}</div>}
      {servers === null && !error && <p className="loading-text" role="status">{t("common.loading")}</p>}
      {servers && servers.length === 0 && (
        <div className="empty">
          <div className="empty-world"><GameArt game="minecraft" /></div>
          <h2>{t("dashboard.emptyTitle")}</h2>
          <p>{t("dashboard.emptyText")}</p>
          <Link to="/new" className="btn big">
            <Plus size={16} />{t("dashboard.createFirst")}
          </Link>
        </div>
      )}

      {servers && servers.length > 0 && filtered.length === 0 && (
        <div className="empty">
          <p>{t("dashboard.noMatches")}</p>
          <button
            className="btn stone"
            onClick={() => {
              setSearch("");
              setGameFilter("all");
              setOnlyRunning(false);
            }}
          >
            {t("dashboard.clearFilters")}
          </button>
        </div>
      )}

      {filtered.length > 0 && (
        <div className="cards">
          {filtered.map((s) => (
            <ServerCard key={s.id} s={s} busy={!!pending[s.id]} onToggle={() => perform(s.id, isUp(s) ? "stop" : "start")} />
          ))}
        </div>
      )}
    </main>
  );
}
