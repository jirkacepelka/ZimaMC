import { Cpu, Link2, MemoryStick, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { formatMB } from "../../api";
import { gameOf, isMinecraft, isRustMinecraft } from "../../games";
import { CopyAddress, Meter } from "../../ui";
import { PregenPanel } from "../../components/PregenPanel";
import type { ServerTabProps } from "../ServerPage";

export default function Overview({ server: s }: ServerTabProps) {
  const { t } = useTranslation();
  const a = s.address;
  const game = s.game ?? gameOf(s.type);
  const mc = isMinecraft(s.type);

  return (
    <div className="stack">
      {isRustMinecraft(s.type) && (
        <div className="notice">{t("overview.pumpkinBadge")} <Link to={`/servers/${s.id}/plugins`}>{t("pumpkin.title")}</Link></div>
      )}

      <div className="panel stack">
        <h2><Link2 size={18} />{t("overview.joinTitle")}</h2>
        {s.status !== "online" && <p className="muted">{t("overview.joinOffline")}</p>}
        {a.domain && (
          <div className="stack-sm">
            <span className="muted">{t("overview.domain")}</span>
            <CopyAddress value={a.domain} />
          </div>
        )}
        {a.tunnel && (
          <div className="stack-sm">
            <span className="muted">{t("overview.tunnel")}</span>
            <CopyAddress value={a.tunnel} />
          </div>
        )}
        {a.public && !a.domain && !a.tunnel && (
          <div className="stack-sm">
            <span className="muted">{t("overview.internet")}</span>
            <CopyAddress value={a.public} />
          </div>
        )}
        {a.lan && (
          <div className="stack-sm">
            <span className="muted">{t("overview.home")}</span>
            <CopyAddress value={a.lan} />
          </div>
        )}
        {!mc && <p className="hint">{t(`games.${game}.joinHint`)}</p>}
        {!a.domain && !a.tunnel && (
          <p className="hint">
            {t("overview.friendsHint")} <Link to={`/servers/${s.id}/domain`}>{t("overview.setupFriends")}</Link>
          </p>
        )}
      </div>

      {s.services.length > 0 && (
        <div className="panel stack">
          <h2>{t("services.title")}</h2>
          {s.services.map((svc) => (
            <div key={`${svc.protocol}:${svc.hostPort}`} className="stack-sm">
              <span className="muted">
                {svc.label || t("services.unnamed")}
                {svc.kind === "game" && ` · ${t("services.gameHint", { port: svc.hostPort, protocol: svc.protocol.toUpperCase() })}`}
              </span>
              <CopyAddress value={svc.url ?? svc.address} open={svc.url} />
              {svc.service === "bluemap" && <p className="hint">{t("services.bluemap")}</p>}
            </div>
          ))}
          <p className="hint">{t("services.hint")}</p>
        </div>
      )}

      {s.stats && <div className="grid2">
        <div className="panel stack-sm">
          <div className="row">
            <span className="metric-name"><MemoryStick size={16} />{t("server.memory")}</span>
            <div className="spacer" />
            <b className="num">{formatMB(s.stats.memoryMB)} / {formatMB(s.containerMemoryMB)}</b>
          </div>
          <Meter label={t("server.memory")} value={s.stats.memoryMB} max={s.containerMemoryMB} />
        </div>
        <div className="panel stack-sm">
          <div className="row">
            <span className="metric-name"><Cpu size={16} />{t("server.cpu")}</span>
            <div className="spacer" />
            <b className="num">{Math.round(s.stats.cpuPercent)} %</b>
          </div>
          <Meter label="CPU" value={s.stats.cpuPercent} max={s.cpus * 100} />
        </div>
      </div>}

      {mc && s.status === "online" && (
        <div className="panel stack">
          <h2><Users size={18} />{t("overview.playersTitle", { online: s.players.online, max: s.properties.maxPlayers })}</h2>
          {s.players.names.length ? (
            <div className="chips">
              {s.players.names.map((n) => (
                <span key={n} className="chip" style={{ paddingRight: 10 }}>
                  {n}
                </span>
              ))}
            </div>
          ) : (
            <p className="muted">{t("overview.noPlayers")}</p>
          )}
        </div>
      )}

      {mc && <PregenPanel server={s} />}

      <div className="panel">
        <dl className="kv">
          <dt>{t("server.game")}</dt>
          <dd>{t(`games.${game}.name`)}</dd>
          <dt>{t("server.type")}</dt>
          <dd>
            {t(`types.${s.type}.name`)} {s.version !== "latest" ? s.version : ""}
          </dd>
          <dt>{t("server.port")}</dt>
          <dd>
            {s.port} ({(s.protocol ?? "tcp").toUpperCase()})
          </dd>
          <dt>{t("server.memory")}</dt>
          <dd>{formatMB(s.memoryMB)}</dd>
          <dt>{t("server.cpu")}</dt>
          <dd>{t("limits.cores", { count: s.cpus })}</dd>
          <dt>{t("overview.lastBackup")}</dt>
          <dd>{s.backup.lastAt ? new Date(s.backup.lastAt).toLocaleString() : t("overview.never")}</dd>
        </dl>
      </div>
    </div>
  );
}
