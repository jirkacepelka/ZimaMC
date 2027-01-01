import { ArrowLeft, Archive, Folder, Globe, LayoutDashboard, Play, Puzzle, RotateCw, Settings2, Square, Terminal, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useNavigationType, useParams } from "react-router-dom";
import type { Server } from "../api";
import { ServerActivity } from "../components/ServerActivity";
import { ServerArtwork, isJavaMinecraft, supportsModrinth } from "../games";
import { StatusPill, useApp, useErrorText, usePoll } from "../ui";
import { inTransition, useServers } from "../useServers";
import { isUp } from "./Dashboard";
import Backups from "./server/Backups";
import Console from "./server/Console";
import Domain from "./server/Domain";
import Files from "./server/Files";
import GameAddons from "./server/GameAddons";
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
  return id ? <ServerDetails key={id} id={id} /> : <Navigate to="/" replace />;
}

function ServerDetails({ id }: { id: string }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { state } = useLocation();
  const navigationType = useNavigationType();
  const { advanced, reloadSystem } = useApp();
  const errorText = useErrorText();
  const { servers, pending, perform, reload, error } = useServers(id);
  const server = servers?.[0];
  const busy = !!pending[id];
  const [updating, setUpdating] = useState<"online" | "offline">();
  useEffect(() => {
    if (server && !inTransition(server)) setUpdating(undefined);
  }, [server]);
  usePoll(() => reloadSystem().catch(() => {}), 5000);

  if (error?.status === 404) return <Navigate to="/" replace />;
  const warning = error && <div className="notice error" role="alert">{errorText(error)} {t("activity.retrying")}</div>;
  if (!server) {
    const initial = navigationType === "PUSH" && state?.activity;
    return <main>{warning}{initial && inTransition(initial)
      ? <ServerActivity server={initial} />
      : !error && <p className="loading-text" role="status">{t("common.loading")}</p>}</main>;
  }

  const hasGameAddons = ["PUMPKIN", "VALHEIM", "TERRARIA", "FACTORIO"].includes(server.type);
  const hasContent = hasGameAddons || supportsModrinth(server.type);
  const hasPlayers = isJavaMinecraft(server.type);
  const isPluginsLabel = ["PUMPKIN", "PAPER", "FOLIA", "TERRARIA"].includes(server.type);
  const tabs: [string, string, boolean, typeof LayoutDashboard][] = [
    ["", t("tabs.overview"), true, LayoutDashboard],
    ["console", t("tabs.console"), true, Terminal],
    ["plugins", isPluginsLabel ? t("tabs.plugins") : t("tabs.mods"), hasContent, Puzzle],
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
              <StatusPill status={server.status} />
            </div>
            {server.note && <p className="card-note">{server.note}</p>}
          </div>
          {up ? (
            <>
              <button className="btn stone" disabled={busy || server.status !== "online"} onClick={() => perform(id, "restart")}>
                <RotateCw size={15} />{t("server.restart")}
              </button>
              <button className="btn danger" disabled={busy || server.status === "stopping" || server.status === "downloading"} onClick={() => perform(id, "stop")}>
                <Square size={13} fill="currentColor" />{t("server.stop")}
              </button>
              {advanced && (server.status === "stopping" || server.status === "starting") && (
                <button className="btn danger" disabled={busy} onClick={() => perform(id, "kill")}>
                  {t("server.kill")}
                </button>
              )}
            </>
          ) : (
            <button className="btn" disabled={busy} onClick={() => perform(id, "start")}>
              <Play size={14} fill="currentColor" />{t("server.start")}
            </button>
          )}
        </div>
        <ServerActivity server={server} updating={updating} />
      </header>
      {warning}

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
            {hasContent && <Route path="plugins" element={hasGameAddons ? <GameAddons {...props} /> : <Plugins {...props} />} />}
            {hasPlayers && <Route path="players" element={<Players {...props} />} />}
            <Route path="domain" element={<Domain {...props} />} />
            <Route path="backups" element={<Backups {...props} />} />
            <Route path="files" element={<Files {...props} />} />
            <Route path="settings" element={<Settings {...props} updating={!!updating} onUpdateImage={() => {
              setUpdating(server.status === "online" ? "online" : "offline");
              void perform(id, "update-image");
            }} />} />
            <Route path="*" element={<Navigate to={`/servers/${id}`} replace />} />
          </Routes>
        </div>
      </div>
    </main>
  );
}
