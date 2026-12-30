import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { post } from "../../api";
import CommandSheet from "../../components/CommandSheet";
import { stageOf } from "../../components/ServerActivity";
import { inTransition } from "../../useServers";
import { useAction } from "../../ui";
import type { ServerTabProps } from "../ServerPage";

const MAX_LINES = 1000;

function lineClass(l: string) {
  if (/\b(ERROR|SEVERE|FATAL)\b|Exception/.test(l)) return "l-err";
  if (/\bWARN(ING)?\b/.test(l)) return "l-warn";
  if (l.startsWith("> ")) return "l-cmd";
  return "l-info";
}

export default function Console({ server }: ServerTabProps) {
  const { t } = useTranslation();
  const [lines, setLines] = useState<string[]>([]);
  const [connection, setConnection] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [cmd, setCmd] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [hIdx, setHIdx] = useState(-1);
  const [run, busy] = useAction();
  const [sheet, setSheet] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: number | undefined;
    const connect = () => {
      let buf = "";
      let first = true;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/api/servers/${server.id}/console`);
      ws.onopen = () => { if (!closed) setConnection("connected"); };
      ws.onmessage = (ev) => {
        if (closed) return;
        buf += String(ev.data);
        const parts = buf.split("\n");
        buf = parts.pop() ?? "";
        // Strip ANSI colour codes from the log.
        const clean = parts
          .map((p) =>
            p
              .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
              .replace(/§x(§[0-9a-f]){6}/gi, "")
              .replace(/§[0-9a-fk-orx]/gi, "")
              .replace(/\r$/, ""),
          )
          // ZimaMC's own RCON connections (one per command) are just noise.
          .filter((p) => !/Thread RCON Client .* (started|shutting down)/.test(p) && !/^\s*(started|shutting down)\s*$/.test(p));
        if (!clean.length) return;
        // The socket replays recent logs. Keep the previous output until the replay arrives.
        const replace = first;
        first = false;
        setLines((ls) => [...(replace ? [] : ls), ...clean].slice(-MAX_LINES));
      };
      ws.onclose = () => {
        if (closed) return;
        setConnection("reconnecting");
        retry = window.setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      ws?.close();
    };
  }, [server.id]);

  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  const send = async () => {
    const c = cmd.trim();
    if (!c || busy || !online) return;
    const r = await run(() => post<{ output: string }>(`/api/servers/${server.id}/command`, { command: c }));
    if (!r) return;
    setHistory((h) => [c, ...h.filter((x) => x !== c)].slice(0, 50));
    setHIdx(-1);
    setCmd((current) => current === cmd ? "" : current);
    setLines((ls) => [...ls, `> ${c}`, ...(r?.output ? r.output.split("\n") : [])].slice(-MAX_LINES));
  };

  const online = server.status === "online";
  const active = inTransition(server);
  const waiting = active ? t(`console.activity.${stageOf(server)}`)
    : online ? t("console.waiting") : server.status === "crashed" ? t("console.crashed") : t("console.offline");

  return (
    <div className="stack">
      {connection !== "connected" && (
        <p className="row muted" role="status"><LoaderCircle className="spin" size={15} />{t(`console.${connection}`)}</p>
      )}
      <div
        className="console"
        role="log"
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!lines.length && connection === "connected" && (
          <span className="row muted">
            {active && <LoaderCircle className="spin" size={15} />}
            {waiting}
            {active && !!server.downloadProgress && <span className="num">{server.downloadProgress} %</span>}
          </span>
        )}
        {lines.map((l, i) => (
          <div key={i} className={lineClass(l)}>
            {l}
          </div>
        ))}
      </div>
      <form
        className="cmd"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          id="console-cmd"
          value={cmd}
          disabled={!online}
          placeholder={online ? t("console.placeholder") : t("console.needsOnline")}
          aria-label={t("console.command")}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && history.length) {
              e.preventDefault();
              const i = Math.min(history.length - 1, hIdx + 1);
              setHIdx(i);
              setCmd(history[i]);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              const i = hIdx - 1;
              setHIdx(Math.max(-1, i));
              setCmd(i >= 0 ? history[i] : "");
            }
          }}
        />
        <button className="btn" disabled={!online || busy || !cmd.trim()}>
          {busy && <LoaderCircle className="spin" size={15} />}
          {t("console.send")}
        </button>
        <button type="button" className="btn stone" onClick={() => setSheet(true)}>
          {t("console.commands")}
        </button>
      </form>
      <p className="hint">{t("console.hint")}</p>
      {sheet && (
        <CommandSheet
          serverId={server.id}
          online={online}
          onClose={() => setSheet(false)}
          onPick={(c) => {
            setCmd(c);
            setSheet(false);
            setTimeout(() => document.getElementById("console-cmd")?.focus(), 0);
          }}
        />
      )}
    </div>
  );
}
