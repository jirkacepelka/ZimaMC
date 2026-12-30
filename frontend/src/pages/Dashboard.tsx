import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { formatBytes, formatMB, get, post, type GameId, type Server } from "../api";
import { accentColor, GameIcon, gameOf, isMinecraft, isRustMinecraft } from "../games";
import { CopyAddress, Meter, StatusPill, useAction, useApp, usePoll } from "../ui";

export function bestAddress(s: Server) {
  return s.address.domain ?? s.address.tunnel ?? s.address.public ?? s.address.lan;
}

export const isUp = (s: Server) => ["online", "starting", "downloading", "stopping"].includes(s.status);

export function ServerCard({ s, onChange }: { s: Server; onChange: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [run, busy] = useAction();
  const addr = bestAddress(s);
  const game = s.game ?? gameOf(s.type);
  const mc = isMinecraft(s.type);
  const rust = isRustMinecraft(s.type);
  const dotColor = accentColor(s.accent);

  return (
    <article className="card">
      <div className="card-head">
        <GameIcon game={game} type={s.type} size={42} />
        <div className="card-title-wrap">
          <div className="card-title-row">
            {dotColor && <span className="accent-marker" style={{ background: dotColor }} aria-hidden="true" />}
            <h3>{s.name}</h3>
          </div>
          <div className="card-sub">
            <span>{t(`games.${game}.name`)}</span>
            <span className="sep">·</span>
            <span>
              {t(`types.${s.type}.name`)}
              {s.version && s.version !== "latest" ? ` ${s.version}` : ""}
            </span>
            {rust && <span className="engine-tag">Rust</span>}
          </div>
        </div>
        <StatusPill status={s.status} progress={s.downloadProgress} />
      </div>

      {s.note && <p className="card-note">{s.note}</p>}

      <div className="card-stats">
        <div className="card-stat-row">
          <span className="muted">{mc ? t("server.players") : t("server.port")}</span>
          <strong className="num">
            {mc
              ? `${s.players.online} / ${s.properties.maxPlayers}`
              : `${s.port} ${(s.protocol ?? "udp").toUpperCase()}`}
          </strong>
        </div>
        <div className="card-stat-row">
          <span className="muted">{t("server.memory")}</span>
          <strong className="num">
            {s.stats
              ? `${formatMB(s.stats.memoryMB)} / ${formatMB(s.containerMemoryMB)}`
              : formatMB(s.memoryMB)}
          </strong>
        </div>
        {s.stats && <Meter value={s.stats.memoryMB} max={s.containerMemoryMB} />}
      </div>

      {addr && <CopyAddress value={addr} />}

      <div className="card-actions">
        <button className="btn stone" onClick={() => nav(`/servers/${s.id}`)}>
          {t("server.manage")}
        </button>
        <div className="spacer" />
        {isUp(s) ? (
          <button
            className="btn danger"
            disabled={busy || s.status === "stopping"}
            onClick={() => run(() => post(`/api/servers/${s.id}/stop`)).then(onChange)}
          >
            {t("server.stop")}
          </button>
        ) : (
          <button
            className="btn"
            disabled={busy}
            onClick={() => run(() => post(`/api/servers/${s.id}/start`)).then(onChange)}
          >
            {t("server.start")}
          </button>
        )}
      </div>
    </article>
  );
}

export default function Dashboard() {
  const { t } = useTranslation();
  const { system, reloadSystem } = useApp();
  const [servers, setServers] = useState<Server[] | null>(null);
  const [search, setSearch] = useState("");
  const [gameFilter, setGameFilter] = useState<GameId | "all">("all");
  const [onlyRunning, setOnlyRunning] = useState(false);

  const load = async () => {
    const r = await get<{ servers: Server[] }>("/api/servers").catch(() => null);
    if (r) setServers(r.servers);
    await reloadSystem().catch(() => {});
  };
  usePoll(load, 3000);

  const usage = system?.usage;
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
      const hay = `${s.name} ${s.note ?? ""} ${s.type} ${g}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <main>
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
      {system?.docker && system.platform === "win32" && (
        <div className="notice">{t(system.runtime === "native" ? "windows.stayOnApp" : "windows.stayOn")}</div>
      )}

      <div className="page-head">
        <div>
          <h1>{t("dashboard.title")}</h1>
          {servers && servers.length > 0 && (
            <p className="muted">{t("dashboard.running", { running, total: servers.length })}</p>
          )}
        </div>
        <div className="spacer" />
        <Link to="/new" className="btn big">
          + {t("dashboard.create")}
        </Link>
      </div>

      {/* Horizontal usage strip is shown in top-nav themes (Minecraft Classic) and on narrow mobile screens */}
      {usage && (
        <div className="usage">
          <div className="usage-card">
            <div className="row">
              <span className="muted">{t("dashboard.memory")}</span>
              <div className="spacer" />
              <b>
                {formatMB(usage.used.memoryMB)} / {usage.limits.memoryMB ? formatMB(usage.limits.memoryMB) : "∞"}
              </b>
            </div>
            <Meter value={usage.used.memoryMB} max={usage.limits.memoryMB || system!.host.memoryMB} reserve={usage.reserved.memoryMB} />
            <span className="hint">{t("dashboard.reserved", { mem: formatMB(usage.reserved.memoryMB) })}</span>
          </div>
          <div className="usage-card">
            <div className="row">
              <span className="muted">{t("dashboard.cpu", { cores: usage.limits.cpus || system!.host.cpus, total: system!.host.cpus })}</span>
              <div className="spacer" />
              <b>{Math.round(usage.used.cpuPercent)} %</b>
            </div>
            <Meter value={usage.used.cpuPercent} max={(usage.limits.cpus || system!.host.cpus) * 100} />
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
      )}

      {servers && servers.length > 1 && (
        <div className="toolbar">
          <div className="search-box">
            <input
              type="search"
              placeholder={t("dashboard.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="segmented" role="group" aria-label={t("dashboard.filterAll")}>
            {presentGames.length > 1 && (
              <>
                <button type="button" className={gameFilter === "all" ? "on" : ""} onClick={() => setGameFilter("all")}>
                  {t("dashboard.filterAll")} ({servers.length})
                </button>
                {presentGames.map((g) => (
                  <button key={g} type="button" className={gameFilter === g ? "on" : ""} onClick={() => setGameFilter(g)}>
                    {t(`games.${g}.name`)}
                  </button>
                ))}
              </>
            )}
            <button type="button" className={onlyRunning ? "on" : ""} onClick={() => setOnlyRunning((v) => !v)}>
              {t("dashboard.filterRunning")} ({running})
            </button>
          </div>
        </div>
      )}

      {servers && servers.length === 0 && (
        <div className="empty">
          <h2>{t("dashboard.emptyTitle")}</h2>
          <p>{t("dashboard.emptyText")}</p>
          <Link to="/new" className="btn big">
            {t("dashboard.createFirst")}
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
            <ServerCard key={s.id} s={s} onChange={load} />
          ))}
        </div>
      )}
    </main>
  );
}
