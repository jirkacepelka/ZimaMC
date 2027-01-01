import { Download, Gamepad2, LoaderCircle, Moon, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { del, formatMB, get, patch, post, type Properties, type Server } from "../../api";
import { PortsEditor } from "../../components/PortsEditor";
import { StoragePanel } from "../../components/StoragePanel";
import { ACCENTS, isJavaMinecraft, isMinecraft, minMemoryForType } from "../../games";
import { Confirm, Expert, useAction, useApp, useToast } from "../../ui";
import { inTransition } from "../../useServers";
import type { ServerTabProps } from "../ServerPage";

export default function Settings({ server, reload, updating, onUpdateImage }: ServerTabProps & {
  updating: boolean;
  onUpdateImage: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const nav = useNavigate();
  const { system } = useApp();
  const [run, busy] = useAction();
  const [name, setName] = useState(server.name);
  const [note, setNote] = useState(server.note ?? "");
  const [accent, setAccent] = useState(server.accent ?? "");
  const [props, setProps] = useState<Properties>(server.properties);
  const [gameOpts, setGameOpts] = useState<Record<string, string | number | boolean>>(server.gameOptions ?? {});
  const [memoryMB, setMemoryMB] = useState(server.memoryMB);
  const [cpus, setCpus] = useState(server.cpus);
  const [port, setPort] = useState(String(server.port));
  const [version, setVersion] = useState(server.version);
  const [versions, setVersions] = useState<string[]>([]);
  const [versionError, setVersionError] = useState(false);
  const [autoStart, setAutoStart] = useState(server.autoStart);
  const [sleepEnabled, setSleepEnabled] = useState(Boolean(server.autoSleep?.enabled));
  const [sleepMinutes, setSleepMinutes] = useState(server.autoSleep?.idleMinutes ?? 20);
  const [restartEnabled, setRestartEnabled] = useState(Boolean(server.autoRestart?.enabled));
  const [restartHour, setRestartHour] = useState(server.autoRestart?.hour ?? 4);
  const [restartEmpty, setRestartEmpty] = useState(server.autoRestart?.onlyWhenEmpty ?? true);
  const [crossplayBusy, setCrossplayBusy] = useState(false);
  const [jvmFlags, setJvmFlags] = useState(server.advanced.jvmFlags ?? "");
  const [javaTag, setJavaTag] = useState(server.advanced.javaImageTag ?? "");
  const [extraEnv, setExtraEnv] = useState(
    Object.entries(server.advanced.extraEnv ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join("\n"),
  );
  const [deleting, setDeleting] = useState(false);
  const [keepFiles, setKeepFiles] = useState(false);

  const mc = isMinecraft(server.type);
  const javaMc = isJavaMinecraft(server.type);
  const canCrossplay = server.type === "PAPER" || server.type === "FOLIA" || server.type === "FABRIC";

  useEffect(() => {
    if (!mc) return;
    get<{ versions: string[] }>(`/api/versions/${server.type}`)
      .then((r) => setVersions(r.versions))
      .catch(() => setVersionError(true));
  }, [server.type, mc]);

  const limits = system?.settings.limits;
  const minMem = minMemoryForType(server.type);
  const maxMem = limits?.memoryMB ? Math.max(minMem, limits.memoryMB - 256) : (system?.host.memoryMB ?? 16384);
  const maxCpu = limits?.cpus || system?.host.cpus || 4;
  const set = <K extends keyof Properties>(k: K, v: Properties[K]) => setProps((p) => ({ ...p, [k]: v }));
  const setOpt = (k: string, v: string | number | boolean) => setGameOpts((o) => ({ ...o, [k]: v }));

  const save = async () => {
    const env = Object.fromEntries(
      extraEnv
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
    );
    const r = await run(() =>
      patch<{ server: Server; restartNeeded: boolean }>(`/api/servers/${server.id}`, {
        name,
        note,
        accent,
        properties: props,
        gameOptions: gameOpts,
        memoryMB,
        cpus,
        port: Number(port),
        version,
        autoStart,
        autoSleep: mc ? { enabled: sleepEnabled, idleMinutes: Math.max(5, Math.min(1440, sleepMinutes)) } : undefined,
        autoRestart: { enabled: restartEnabled, hour: restartHour, onlyWhenEmpty: restartEmpty },
        advanced: { jvmFlags, javaImageTag: javaTag, extraEnv: env },
      }),
    );
    if (r) {
      toast(r.restartNeeded ? t("settings.savedRestart") : t("common.saved"));
      await reload();
    }
  };

  return (
    <div className="stack">
      {system?.runtime === "docker" && (
        <section className="panel row image-update">
          <div className="stack-sm">
            <h2>{t("settings.image")}</h2>
            <p className="muted">{t("settings.imageHint")}</p>
          </div>
          <button className="btn stone" disabled={busy || updating || inTransition(server) || server.move?.state === "copying"} onClick={onUpdateImage}>
            {updating ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
            {t(updating ? "settings.updatingImage" : "settings.updateImage")}
          </button>
        </section>
      )}
      <div className="panel stack">
        <h2>{t("settings.general")}</h2>
        <div className="grid2">
          <label className="field">
            {t("settings.name")}
            <input id="set-name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            {t("newServer.noteLabel")}
            <input id="set-note" maxLength={80} value={note} placeholder={t("newServer.notePlaceholder")} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>

        <div className="field">
          {t("newServer.accentLabel")}
          <div className="accent-picker">
            <button type="button" className="accent-dot none" aria-pressed={accent === ""} title={t("newServer.accentNone")} onClick={() => setAccent("")}>
              ×
            </button>
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                className="accent-dot"
                style={{ background: a.color }}
                aria-pressed={accent === a.id}
                aria-label={a.id}
                onClick={() => setAccent(a.id)}
              >
                {accent === a.id ? "✓" : ""}
              </button>
            ))}
          </div>
        </div>

        {mc && (
          <>
            <label className="field">
              {t("settings.motd")}
              <input id="set-motd" maxLength={120} value={props.motd} onChange={(e) => set("motd", e.target.value)} />
            </label>
            <div className="grid2">
              <label className="field">
                {t("settings.gamemode")}
                <select id="set-mode" value={props.gamemode} onChange={(e) => set("gamemode", e.target.value as Properties["gamemode"])}>
                  {(["survival", "creative", "adventure", "spectator"] as const).map((m) => (
                    <option key={m} value={m}>
                      {t(`settings.modes.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t("settings.difficulty")}
                <select id="set-diff" value={props.difficulty} onChange={(e) => set("difficulty", e.target.value as Properties["difficulty"])}>
                  {(["peaceful", "easy", "normal", "hard"] as const).map((m) => (
                    <option key={m} value={m}>
                      {t(`settings.difficulties.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                {t("settings.maxPlayers")}
                <input id="set-max" type="number" min={1} max={500} value={props.maxPlayers} onChange={(e) => set("maxPlayers", Number(e.target.value))} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={props.pvp} onChange={(e) => set("pvp", e.target.checked)} />
              {t("settings.pvp")}
            </label>
          </>
        )}

        {server.type === "VALHEIM" && (
          <>
            <div className="grid2">
              <label className="field">
                {t("gameOpts.worldName")}
                <input value={String(gameOpts.worldName ?? "")} onChange={(e) => setOpt("worldName", e.target.value)} />
              </label>
              <label className="field">
                {t("gameOpts.valheimPassword")}
                <input value={String(gameOpts.password ?? "")} onChange={(e) => setOpt("password", e.target.value)} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={Boolean(gameOpts.crossplay)} onChange={(e) => setOpt("crossplay", e.target.checked)} />
              {t("gameOpts.valheimCrossplay")}
            </label>
            <label className="check">
              <input type="checkbox" checked={Boolean(gameOpts.public)} onChange={(e) => setOpt("public", e.target.checked)} />
              {t("gameOpts.serverPublic")}
            </label>
            <label className="check">
              <input type="checkbox" checked={Boolean(gameOpts.bepinex)} onChange={(e) => setOpt("bepinex", e.target.checked)} />
              {t("gameOpts.valheimBepinex")}
            </label>
          </>
        )}

        {server.type === "FACTORIO" && (
          <div className="grid2">
            <label className="field">
              {t("gameOpts.saveName")}
              <input value={String(gameOpts.saveName ?? "")} onChange={(e) => setOpt("saveName", e.target.value)} />
            </label>
            <label className="check" style={{ alignSelf: "end", paddingBottom: 10 }}>
              <input type="checkbox" checked={Boolean(gameOpts.public)} onChange={(e) => setOpt("public", e.target.checked)} />
              {t("gameOpts.serverPublic")}
            </label>
          </div>
        )}

        {server.type === "PALWORLD" && (
          <>
            <div className="grid2">
              <label className="field">
                {t("gameOpts.serverPassword")}
                <input value={String(gameOpts.password ?? "")} onChange={(e) => setOpt("password", e.target.value)} />
              </label>
              <label className="field">
                {t("gameOpts.adminPassword")}
                <input value={String(gameOpts.adminPassword ?? "")} onChange={(e) => setOpt("adminPassword", e.target.value)} />
              </label>
              <label className="field">
                {t("settings.maxPlayers")}
                <input id="set-max" type="number" min={1} max={32} value={props.maxPlayers} onChange={(e) => set("maxPlayers", Number(e.target.value))} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={Boolean(gameOpts.community)} onChange={(e) => setOpt("community", e.target.checked)} />
              {t("gameOpts.serverPublic")}
            </label>
          </>
        )}

        {server.type === "TERRARIA" && (
          <div className="grid2">
            <label className="field">
              {t("gameOpts.worldName")}
              <input value={String(gameOpts.worldName ?? "")} onChange={(e) => setOpt("worldName", e.target.value)} />
            </label>
            <label className="field">
              {t("gameOpts.serverPassword")}
              <input value={String(gameOpts.password ?? "")} onChange={(e) => setOpt("password", e.target.value)} />
            </label>
            <label className="field">
              {t("settings.maxPlayers")}
              <input id="set-max" type="number" min={1} max={255} value={props.maxPlayers} onChange={(e) => set("maxPlayers", Number(e.target.value))} />
            </label>
          </div>
        )}

        <label className="check">
          <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
          {t("settings.autoStart")}
        </label>
      </div>

      <div className="panel stack">
        <h2>{t("settings.performance")}</h2>
        <label className="field">
          <span className="row">
            {t("server.memory")} <span className="spacer" />
            <span className="num">{formatMB(memoryMB)}</span>
          </span>
          <input id="set-mem" type="range" min={minMem} max={Math.max(maxMem, memoryMB)} step={256} value={memoryMB} onChange={(e) => setMemoryMB(Number(e.target.value))} />
        </label>
        <label className="field">
          <span className="row">
            {t("server.cpu")} <span className="spacer" />
            <span className="num">{t("limits.cores", { count: cpus })}</span>
          </span>
          <input id="set-cpu" type="range" min={0.5} max={Math.max(maxCpu, cpus)} step={0.5} value={cpus} onChange={(e) => setCpus(Number(e.target.value))} />
        </label>
        <p className="hint">{t("settings.performanceHint")}</p>
      </div>

      {canCrossplay && (
        <div className="panel row image-update">
          <div className="stack-sm">
            <h2 className="row" style={{ gap: 8 }}><Gamepad2 size={17} />{t("settings.crossplayTitle")}</h2>
            <p className="muted">{t("settings.crossplayHint")}</p>
          </div>
          <button
            type="button"
            className={server.crossplay ? "btn stone" : "btn"}
            disabled={busy || crossplayBusy}
            onClick={async () => {
              setCrossplayBusy(true);
              const r = await run(() =>
                server.crossplay
                  ? del<{ ok: boolean; restartNeeded: boolean }>(`/api/servers/${server.id}/crossplay`)
                  : post<{ ok: boolean; restartNeeded: boolean }>(`/api/servers/${server.id}/crossplay`),
              );
              setCrossplayBusy(false);
              if (r) {
                toast(r.restartNeeded ? t("settings.savedRestart") : t("common.saved"));
                await reload();
              }
            }}
          >
            {crossplayBusy && <LoaderCircle className="spin" size={15} />}
            {t(server.crossplay ? "settings.crossplayDisable" : "settings.crossplayEnable")}
          </button>
        </div>
      )}

      <div className="panel stack">
        <h2>{t("settings.automationTitle")}</h2>
        {mc && (
          <div className="stack-sm">
            <label className="check">
              <input type="checkbox" checked={sleepEnabled} onChange={(e) => setSleepEnabled(e.target.checked)} />
              <Moon size={15} /> {t("settings.autoSleep")}
            </label>
            <p className="hint">{t("settings.autoSleepHint")}</p>
            {sleepEnabled && (
              <label className="field" style={{ maxWidth: 220 }}>
                {t("settings.autoSleepMinutes")}
                <input
                  type="number"
                  min={5}
                  max={1440}
                  value={sleepMinutes}
                  onChange={(e) => setSleepMinutes(Number(e.target.value) || 20)}
                />
              </label>
            )}
          </div>
        )}
        <div className="stack-sm">
          <label className="check">
            <input type="checkbox" checked={restartEnabled} onChange={(e) => setRestartEnabled(e.target.checked)} />
            <RotateCw size={15} /> {t("settings.autoRestart")}
          </label>
          <p className="hint">{t("settings.autoRestartHint")}</p>
          {restartEnabled && (
            <div className="grid2">
              <label className="field">
                {t("settings.autoRestartHour")}
                <select value={restartHour} onChange={(e) => setRestartHour(Number(e.target.value))}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, "0")}:00
                    </option>
                  ))}
                </select>
              </label>
              <label className="check" style={{ alignSelf: "end", paddingBottom: 10 }}>
                <input type="checkbox" checked={restartEmpty} onChange={(e) => setRestartEmpty(e.target.checked)} />
                {t("settings.autoRestartEmpty")}
              </label>
            </div>
          )}
        </div>
      </div>

      <StoragePanel server={server} reload={reload} />

      <Expert>
        <div className="grid2">
          <label className="field">
            {t("server.port")}
            <input id="set-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} />
          </label>
          {mc && (
            <label className="field">
              {t("settings.viewDistance")}
              <input id="set-view" type="number" min={3} max={32} value={props.viewDistance} onChange={(e) => set("viewDistance", Number(e.target.value))} />
            </label>
          )}
          {mc && (
            <label className="field">
              {t("settings.version")}
              <select id="set-version" value={version} onChange={(e) => setVersion(e.target.value)}>
                {[...new Set([server.version, ...versions])].map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
              {versionError && <span className="error-text">{t("errors.versions_unavailable")}</span>}
            </label>
          )}
          {javaMc && (
            <label className="field">
              {t("settings.java")}
              <select id="set-java" value={javaTag} onChange={(e) => setJavaTag(e.target.value)}>
                <option value="">{t("settings.javaAuto")}</option>
                {["java8", "java11", "java17", "java21", "java25"].map((j) => (
                  <option key={j} value={j}>
                    {j}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {mc && version !== server.version && <div className="notice warn">{t("settings.versionWarn")}</div>}
        {mc && (
          <>
            <label className="check">
              <input type="checkbox" checked={props.onlineMode} onChange={(e) => set("onlineMode", e.target.checked)} />
              {t("settings.onlineMode")}
            </label>
            {!props.onlineMode && <div className="notice warn">{t("settings.offlineWarn")}</div>}
          </>
        )}
        {javaMc && (
          <label className="field">
            {t("settings.jvmFlags")}
            <input id="set-jvm" className="mono" value={jvmFlags} placeholder="-XX:+UseG1GC" onChange={(e) => setJvmFlags(e.target.value)} />
          </label>
        )}
        {system?.runtime === "native" ? (
          mc && <p className="hint">{t("settings.propertiesHint")}</p>
        ) : (
          <>
            <label className="field">
              {t("settings.extraEnv")}
              <textarea id="set-env" rows={4} value={extraEnv} placeholder={"SPAWN_PROTECTION=0\nALLOW_FLIGHT=true"} onChange={(e) => setExtraEnv(e.target.value)} />
            </label>
            <p className="hint">{t("settings.extraEnvHint")}</p>
          </>
        )}
        <PortsEditor server={server} onSaved={reload} />
      </Expert>

      <div className="row">
        <button className="btn danger" disabled={busy} onClick={() => setDeleting(true)}>
          {t("settings.delete")}
        </button>
        <div className="spacer" />
        <button className="btn big" disabled={busy || !name.trim()} onClick={save}>
          {busy && !deleting && <LoaderCircle className="spin" size={16} />}
          {t("common.save")}
        </button>
      </div>

      {deleting && (
        <Confirm
          title={t("settings.deleteTitle", { name: server.name })}
          text={t("settings.deleteText")}
          confirmLabel={t("settings.deleteConfirm")}
          danger
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            const r = await run(() => del(`/api/servers/${server.id}?deleteFiles=${!keepFiles}`));
            if (r) nav("/");
          }}
        >
          <label className="check">
            <input type="checkbox" checked={keepFiles} onChange={(e) => setKeepFiles(e.target.checked)} />
            {t("settings.keepFiles")}
          </label>
        </Confirm>
      )}
    </div>
  );
}
