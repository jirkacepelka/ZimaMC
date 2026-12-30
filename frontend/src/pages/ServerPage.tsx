import { ArrowLeft, Archive, Folder, Globe, LayoutDashboard, Play, Puzzle, RotateCw, Settings2, Square, Terminal, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { ApiError, get, post, type Server } from "../api";
import { ServerArtwork, isJavaMinecraft, supportsModrinth } from "../games";
import { StatusPill, useAction, useApp, usePoll } from "../ui";
import { isUp } from "./Dashboard";
import Backups from "./server/Backups";
import Console from "./server/Console";
import Domain from "./server/Domain";
import Files from "./server/Files";
import Overview from "./server/Overview";
import Players from "./server/Players";
import Plugins from "./server/Plugins";
import Settings from "./server/Settings";

export interface ServerTabProps {
  server: Server;
  reload: () => Promise<void>;
}

export default function ServerPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const { advanced, reloadSystem } = useApp();
  const [server, setServer] = useState<Server | null>(null);
  const [gone, setGone] = useState(false);
  const [run, busy] = useAction();

  const reload = async () => {
    try {
      setServer((await get<{ server: Server }>(`/api/servers/${id}`)).server);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGone(true);
    }
  };
  usePoll(reload, 3000, [id]);
  usePoll(() => reloadSystem().catch(() => {}), 5000);

  if (gone) return <Navigate to="/" replace />;
  if (!server) return <main />;

  const hasContent = supportsModrinth(server.type);
  const hasPlayers = isJavaMinecraft(server.type);
  const tabs: [string, string, boolean, typeof LayoutDashboard][] = [
    ["", t("tabs.overview"), true, LayoutDashboard],
    ["console", t("tabs.console"), true, Terminal],
    ["plugins", server.type === "PAPER" || server.type === "FOLIA" ? t("tabs.plugins") : t("tabs.mods"), hasContent, Puzzle],
    ["players", t("tabs.players"), hasPlayers, Users],
    ["domain", t("tabs.domain"), true, Globe],
    ["backups", t("tabs.backups"), true, Archive],
    ["files", t("tabs.files"), true, Folder],
    ["settings", t("tabs.settings"), true, Settings2],
  ];
  const up = isUp(server);
  const props = { server, reload };

  return (
    <main className="server-page">
      <Link to="/" className="breadcrumb">
        <ArrowLeft size={15} />{t("nav.servers")}
      </Link>
      <header className="server-header">
        <div className="card-cover">
          <ServerArtwork server={server} />
        </div>
        <div className="server-heading">
          <div className="server-identity">
            <div className="row">
              <h1>{server.name}</h1>
              <StatusPill status={server.status} progress={server.downloadProgress} />
            </div>
            {server.note && <p className="card-note">{server.note}</p>}
          </div>
          {up ? (
            <>
              <button className="btn stone" disabled={busy || server.status !== "online"} onClick={() => run(() => post(`/api/servers/${id}/restart`)).then(reload)}>
                <RotateCw size={15} />{t("server.restart")}
              </button>
              <button className="btn danger" disabled={busy || server.status === "stopping"} onClick={() => run(() => post(`/api/servers/${id}/stop`)).then(reload)}>
                <Square size={13} fill="currentColor" />{t("server.stop")}
              </button>
              {advanced && server.status === "stopping" && (
                <button className="btn danger" onClick={() => run(() => post(`/api/servers/${id}/kill`)).then(reload)}>
                  {t("server.kill")}
                </button>
              )}
            </>
          ) : (
            <button className="btn" disabled={busy} onClick={() => run(() => post(`/api/servers/${id}/start`)).then(reload)}>
              <Play size={14} fill="currentColor" />{t("server.start")}
            </button>
          )}
        </div>
      </header>

      {server.problem && (server.status === "crashed" || server.status === "offline") ? (
        <div className="notice error">
          {t(`problems.${server.problem.code}`, { ...server.problem.params, defaultValue: t("server.crashed") })}{" "}
          <button className="link" onClick={() => nav(`/servers/${id}/console`)}>
            {t("server.openConsole")}
          </button>
        </div>
      ) : server.status === "crashed" && (
        <div className="notice error">
          {t("server.crashed")}{" "}
          <button className="link" onClick={() => nav(`/servers/${id}/console`)}>
            {t("server.openConsole")}
          </button>
        </div>
      )}

      <div className="split">
        <nav className="side" aria-label={t("tabs.label")}>
          {tabs
            .filter(([, , show]) => show)
            .map(([path, label, , Icon]) => (
              <NavLink key={path} to={`/servers/${id}/${path}`} end={path === ""} className={({ isActive }) => (isActive ? "active" : "")}>
                <Icon size={16} />{label}
              </NavLink>
            ))}
        </nav>
        <div style={{ minWidth: 0 }}>
          <Routes>
            <Route index element={<Overview {...props} />} />
            <Route path="console" element={<Console {...props} />} />
            {hasContent && <Route path="plugins" element={<Plugins {...props} />} />}
            {hasPlayers && <Route path="players" element={<Players {...props} />} />}
            <Route path="domain" element={<Domain {...props} />} />
            <Route path="backups" element={<Backups {...props} />} />
            <Route path="files" element={<Files {...props} />} />
            <Route path="settings" element={<Settings {...props} />} />
            <Route path="*" element={<Navigate to={`/servers/${id}`} replace />} />
          </Routes>
        </div>
      </div>
    </main>
  );
}
