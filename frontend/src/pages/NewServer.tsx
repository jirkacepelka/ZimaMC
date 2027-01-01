import { ArrowRight, Check, FileArchive, LoaderCircle, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ApiError, formatBytes, formatMB, get, post, type GameId, type Server, type ServerType } from "../api";
import { ChunkyPlanner } from "../components/ChunkyPlanner";
import { ProgressBar } from "../components/ServerActivity";
import { StoragePicker, useStorage } from "../components/StoragePicker";
import {
  ACCENTS,
  GAMES,
  GameArt,
  GameIcon,
  isJavaMinecraft,
  isMinecraft,
  isRustMinecraft,
  minMemoryForType,
  overheadForType,
  sizesForType,
  supportsModrinth,
} from "../games";
import { Expert, useApp, useErrorText, useToast } from "../ui";

type Size = "small" | "medium" | "large";
type McKind = "plugins" | "rust" | "vanilla" | "mods";

const mcKindToType = (k: McKind, loader: "FABRIC" | "FORGE", pluginServer: "PAPER" | "FOLIA"): ServerType =>
  k === "plugins" ? pluginServer : k === "rust" ? "PUMPKIN" : k === "vanilla" ? "VANILLA" : loader;

export default function NewServer() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const toast = useToast();
  const errorText = useErrorText();
  const { system, advanced } = useApp();

  const [step, setStep] = useState(1);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step]);
  const [game, setGame] = useState<GameId>("minecraft");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [accent, setAccent] = useState("");

  // Minecraft options
  const [mcKind, setMcKind] = useState<McKind>("plugins");
  const [loader, setLoader] = useState<"FABRIC" | "FORGE">("FABRIC");
  const [pluginServer, setPluginServer] = useState<"PAPER" | "FOLIA">("PAPER");
  const [versions, setVersions] = useState<string[] | null>(null);
  const [versionError, setVersionError] = useState("");
  const [version, setVersion] = useState("");

  // Other game options
  const [worldName, setWorldName] = useState("");
  const [serverPass, setServerPass] = useState("");
  const [adminPass, setAdminPass] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [crossplay, setCrossplay] = useState(true);
  const [bepinex, setBepinex] = useState(false);
  const [worldSize, setWorldSize] = useState(2);

  // Size & storage
  const [size, setSize] = useState<Size>("small");
  const [memoryMB, setMemoryMB] = useState<number>(2048);
  const [cpus, setCpus] = useState(2);
  const [players, setPlayers] = useState("10");
  const [storageInfo] = useStorage();
  const [storage, setStorage] = useState("");
  const [chunky, setChunky] = useState<boolean | null>(null);
  const [backups, setBackups] = useState(true);
  const [radius, setRadius] = useState<number | null>(null);
  const [port, setPort] = useState("");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [busyPhase, setBusyPhase] = useState<"creating" | "importing">("creating");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const importRef = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    feedback.current?.scrollIntoView({ block: "nearest" });
  }, [busy, error]);

  const type: ServerType =
    game === "minecraft"
      ? mcKindToType(mcKind, loader, pluginServer)
      : (GAMES.find((g) => g.id === game)?.defaultType ?? "VALHEIM");

  const sizes = sizesForType(type);
  const minMem = minMemoryForType(type);
  const limits = system?.settings.limits;
  const maxMem = limits?.memoryMB ? Math.max(minMem, limits.memoryMB - 256) : (system?.host.memoryMB ?? 16384);
  const maxCpu = limits?.cpus || system?.host.cpus || 4;
  const playersOk = Number(players) >= 1 && Number(players) <= 500;
  const overBudget =
    Boolean(limits?.memoryMB) &&
    overheadForType(type, memoryMB) + (system?.usage.reserved.memoryMB ?? 0) > (limits?.memoryMB ?? 0);

  const worldStep = supportsModrinth(type) && !importFile;
  const showStorage = Boolean(storageInfo && (storageInfo.locations.length > 1 || advanced || storageInfo.mountHint));
  const needsDocker = system?.runtime === "native" && !(GAMES.find((g) => g.id === game)?.nativeReady ?? false);

  // Adjust default memory & players whenever game/engine changes
  useEffect(() => {
    const nextSizes = sizesForType(type);
    setSize("small");
    setMemoryMB(Math.min(nextSizes.small, maxMem));
    const g = GAMES.find((x) => x.id === game);
    if (g) setPlayers(String(g.defaultPlayers));
  }, [type, game, maxMem]);

  useEffect(() => {
    if (!isMinecraft(type)) {
      setVersions(["latest"]);
      setVersion("latest");
      setVersionError("");
      return;
    }
    let active = true;
    setVersions(null);
    setVersion("");
    setVersionError("");
    get<{ versions: string[] }>(`/api/versions/${type}`)
      .then((r) => {
        if (active) setVersions(r.versions);
      })
      .catch((e) => { if (active) setVersionError(errorText(e)); });
    return () => { active = false; };
  }, [type, errorText]);

  useEffect(() => setCpus(Math.min(2, maxCpu)), [maxCpu]);

  const where = storage || storageInfo?.locations[0]?.path || "";
  useEffect(() => {
    if (worldStep) post("/api/benchmark", { storage: where }).catch(() => {});
  }, [where, worldStep]);

  const pickSize = (s: Size) => {
    setSize(s);
    setMemoryMB(Math.min(sizes[s], maxMem));
  };

  const buildGameOptions = () => {
    const safeWorld = (worldName || name).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 24) || "world";
    switch (type) {
      case "VALHEIM":
        return {
          worldName: safeWorld,
          password: serverPass.trim().length >= 5 ? serverPass.trim() : "valheim",
          public: isPublic,
          crossplay,
          bepinex,
        };
      case "FACTORIO":
        return { saveName: safeWorld, public: isPublic };
      case "PALWORLD":
        return { password: serverPass.trim(), adminPassword: adminPass.trim() || "admin", community: isPublic };
      case "TERRARIA":
        return { worldName: safeWorld, worldSize, password: serverPass.trim() };
      case "BEDROCK":
        return { levelName: safeWorld, allowCheats: false };
      case "VINTAGESTORY":
        return { worldName: safeWorld, password: serverPass.trim() };
      default:
        return undefined;
    }
  };

  const valheimPassBad = type === "VALHEIM" && serverPass.trim().length > 0 && serverPass.trim().length < 5;

  const create = async () => {
    setBusy(true);
    setBusyPhase("creating");
    setError("");
    try {
      type Problem = { error: string; params: Record<string, unknown> };
      const r = await post<{ server: Server; startError?: Problem; pregenError?: Problem }>("/api/servers", {
        name,
        note: note.trim() || undefined,
        accent: accent || undefined,
        type,
        version: version || versions?.[0] || "latest",
        size,
        maxPlayers: Number(players),
        memoryMB,
        cpus,
        port: port ? Number(port) : undefined,
        storage: storage || undefined,
        backup: { everyHours: backups ? 24 : 0 },
        gameOptions: buildGameOptions(),
        pregen: worldStep && chunky && radius ? { radius } : undefined,
        start: importFile ? false : true,
      });
      if (importFile) {
        setBusyPhase("importing");
        const fd = new FormData();
        fd.append("file", importFile, importFile.name);
        const res = await fetch(`/api/servers/${r.server.id}/import`, {
          method: "POST",
          credentials: "same-origin",
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(data.error ?? "internal", data.params ?? {}, res.status);
        await post(`/api/servers/${r.server.id}/start`).catch(() => {});
      }
      if (r.pregenError) {
        toast(t("chunky.installFailed", { reason: t(`errors.${r.pregenError.error}`, { ...r.pregenError.params, defaultValue: r.pregenError.error }) }), true);
      }
      if (r.startError) {
        toast(t("newServer.createdNotStarted", { reason: t(`errors.${r.startError.error}`, r.startError.params) }), true);
      } else {
        toast(importFile ? t("newServer.imported") : t("newServer.created"));
      }
      const { id, status, stage, downloadProgress } = r.server;
      nav(`/servers/${id}/console`, { state: { activity: { status: importFile ? "starting" : status, stage, downloadProgress } } });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const stepLabels = [
    t("newServer.stepGame"),
    t("newServer.stepDetails"),
    t("newServer.stepSize"),
    ...(worldStep ? [t("newServer.stepWorld")] : []),
  ];

  const feedbackPanel = busy ? (
    <div className="stack-sm" ref={feedback}>
      <div className="row" role="status">
        <LoaderCircle className="spin" size={17} />
        <strong>{busyPhase === "importing" ? t("newServer.importing") : t("newServer.creating")}</strong>
        <span className="muted">
          {busyPhase === "importing"
            ? t("newServer.importingHint")
            : t(worldStep && chunky ? "newServer.preparingWorld" : "newServer.preparing")}
        </span>
      </div>
      <ProgressBar label={busyPhase === "importing" ? t("newServer.importing") : t("newServer.creating")} />
    </div>
  ) : error && <div ref={feedback} role="alert" className="notice error">{error}</div>;

  return (
    <main className="narrow wizard">
      <h1>{t("newServer.title")}</h1>
      <div className="steps">
        {stepLabels.map((label, i) => (
          <span key={label} aria-current={step === i + 1 ? "step" : undefined} className={`step${step === i + 1 ? " cur" : step > i + 1 ? " done" : ""}`}>
            <span>{step > i + 1 ? <Check size={14} /> : i + 1}</span>{label}
          </span>
        ))}
      </div>

      {step === 1 && (
        <div className="stack">
          <div className="stack-sm">
            <h2>{t("newServer.pickGameTitle")}</h2>
            <p className="muted">{t("newServer.pickGameHint")}</p>
          </div>
          <div className="game-grid">
            {GAMES.map((g) => (
              <button
                key={g.id}
                type="button"
                className="choice game-choice"
                aria-pressed={game === g.id}
                onClick={() => setGame(g.id)}
              >
                <span className="game-thumb"><GameArt game={g.id} /></span>
                <span className="choice-body">
                  <b>
                    {t(`games.${g.id}.name`)}
                    <span className="choice-check">{game === g.id && <Check size={13} strokeWidth={3} />}</span>
                  </b>
                  <small>{t(`games.${g.id}.text`)}</small>
                  <span className="row">
                    {g.nativeReady ? (
                      <span className="badge native">{t("newServer.badgeAll")}</span>
                    ) : (
                      <span className="badge docker">Docker / ZimaOS</span>
                    )}
                    <span className="badge">{g.protocol.toUpperCase()} {g.defaultPort}</span>
                  </span>
                </span>
              </button>
            ))}
          </div>
          {needsDocker && <div className="notice warn">{t("newServer.dockerOnlyHint")}</div>}
          <div className="row">
            <div className="spacer" />
            <button className="btn big" onClick={() => setStep(2)}>
              {t("common.next")} <ArrowRight size={16} />
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <form
          className="panel stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !valheimPassBad) setStep(3);
          }}
        >
          <div className="wizard-cover"><GameArt game={game} type={type} /></div>
          <h2><GameIcon game={game} type={type} size={19} />{t("newServer.detailsTitle", { game: t(`games.${game}.name`) })}</h2>
          <div className="grid2">
            <label className="field">
              {t("newServer.nameLabel")}
              <input
                id="new-name"
                autoFocus
                maxLength={40}
                value={name}
                placeholder={t(`games.${game}.placeholder`)}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              {t("newServer.noteLabel")}
              <input
                id="new-note"
                maxLength={80}
                value={note}
                placeholder={t("newServer.notePlaceholder")}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
          </div>

          <div className="field">
            {t("newServer.accentLabel")}
            <div className="accent-picker">
              <button
                type="button"
                className="accent-dot none"
                aria-pressed={accent === ""}
                title={t("newServer.accentNone")}
                onClick={() => setAccent("")}
              >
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

          {game === "minecraft" && (
            <>
              <div className="field">
                {t("newServer.gameTitle")}
                <div className="choices engines">
                  {(["plugins", "rust", "vanilla", "mods"] as McKind[]).map((k) => (
                    <button key={k} type="button" className="choice" aria-pressed={mcKind === k} onClick={() => setMcKind(k)}>
                      <b>
                        {t(`newServer.kind.${k}.name`)}
                      </b>
                      <small>{t(`newServer.kind.${k}.text`)}</small>
                    </button>
                  ))}
                </div>
              </div>

              {mcKind === "plugins" && (
                <div className="choices">
                  {(["PAPER", "FOLIA"] as const).map((l) => (
                    <button key={l} type="button" className="choice" aria-pressed={pluginServer === l} onClick={() => setPluginServer(l)}>
                      <b>{t(`types.${l}.name`)}</b>
                      <small>{t(`types.${l}.text`)}</small>
                    </button>
                  ))}
                </div>
              )}

              {mcKind === "mods" && (
                <div className="choices">
                  {(["FABRIC", "FORGE"] as const).map((l) => (
                    <button key={l} type="button" className="choice" aria-pressed={loader === l} onClick={() => setLoader(l)}>
                      <b>{t(`types.${l}.name`)}</b>
                      <small>{t(`types.${l}.text`)}</small>
                    </button>
                  ))}
                </div>
              )}

              {isRustMinecraft(type) && (
                <div className="notice ok">{t("newServer.pumpkinInfo")}</div>
              )}

              <label className="field">
                {t("newServer.version")}
                <select id="new-version" value={version} onChange={(e) => setVersion(e.target.value)} disabled={!versions}>
                  <option value="">{versions?.[0] ? t("newServer.latest", { version: versions[0] }) : t("common.loading")}</option>
                  {versions?.slice(1, 60).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {versionError && <p className="error-text">{versionError}</p>}
              {isJavaMinecraft(type) && <p className="hint">{t("newServer.versionHint")}</p>}
            </>
          )}

          {type === "VALHEIM" && (
            <div className="stack">
              <div className="grid2">
                <label className="field">
                  {t("gameOpts.worldName")}
                  <input value={worldName} placeholder="Midgard" onChange={(e) => setWorldName(e.target.value)} />
                </label>
                <label className="field">
                  {t("gameOpts.valheimPassword")}
                  <input value={serverPass} placeholder="valheim" onChange={(e) => setServerPass(e.target.value)} />
                  <span className="hint">{t("gameOpts.valheimPasswordHint")}</span>
                </label>
              </div>
              {valheimPassBad && <p className="error-text">{t("gameOpts.valheimPasswordShort")}</p>}
              <label className="check">
                <input type="checkbox" checked={crossplay} onChange={(e) => setCrossplay(e.target.checked)} />
                {t("gameOpts.valheimCrossplay")}
              </label>
              <label className="check">
                <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
                {t("gameOpts.serverPublic")}
              </label>
              <label className="check">
                <input type="checkbox" checked={bepinex} onChange={(e) => setBepinex(e.target.checked)} />
                {t("gameOpts.valheimBepinex")}
              </label>
            </div>
          )}

          {type === "FACTORIO" && (
            <div className="grid2">
              <label className="field">
                {t("gameOpts.saveName")}
                <input value={worldName} placeholder="factory" onChange={(e) => setWorldName(e.target.value)} />
              </label>
              <label className="check" style={{ alignSelf: "end", paddingBottom: 10 }}>
                <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
                {t("gameOpts.serverPublic")}
              </label>
            </div>
          )}

          {type === "PALWORLD" && (
            <div className="stack">
              <div className="grid2">
                <label className="field">
                  {t("gameOpts.serverPassword")}
                  <input value={serverPass} placeholder={t("gameOpts.optional")} onChange={(e) => setServerPass(e.target.value)} />
                </label>
                <label className="field">
                  {t("gameOpts.adminPassword")}
                  <input value={adminPass} placeholder="admin" onChange={(e) => setAdminPass(e.target.value)} />
                </label>
              </div>
              <label className="check">
                <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
                {t("gameOpts.serverPublic")}
              </label>
            </div>
          )}

          {type === "TERRARIA" && (
            <div className="grid2">
              <label className="field">
                {t("gameOpts.worldName")}
                <input value={worldName} placeholder="TerrariaWorld" onChange={(e) => setWorldName(e.target.value)} />
              </label>
              <label className="field">
                {t("gameOpts.worldSize")}
                <select value={worldSize} onChange={(e) => setWorldSize(Number(e.target.value))}>
                  <option value={1}>{t("newServer.size.small")}</option>
                  <option value={2}>{t("newServer.size.medium")}</option>
                  <option value={3}>{t("newServer.size.large")}</option>
                </select>
              </label>
              <label className="field">
                {t("gameOpts.serverPassword")}
                <input value={serverPass} placeholder={t("gameOpts.optional")} onChange={(e) => setServerPass(e.target.value)} />
              </label>
            </div>
          )}

          {(type === "BEDROCK" || type === "VINTAGESTORY") && (
            <div className="grid2">
              <label className="field">
                {t("gameOpts.worldName")}
                <input value={worldName} placeholder={type === "BEDROCK" ? "BedrockWorld" : "Homestead"} onChange={(e) => setWorldName(e.target.value)} />
              </label>
              {type === "VINTAGESTORY" && (
                <label className="field">
                  {t("gameOpts.serverPassword")}
                  <input value={serverPass} placeholder={t("gameOpts.optional")} onChange={(e) => setServerPass(e.target.value)} />
                </label>
              )}
            </div>
          )}

          <div className="field">
            {t("newServer.importLabel")}
            <input
              ref={importRef}
              type="file"
              accept=".zip,.tar.gz,.tgz"
              hidden
              onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
            />
            {importFile ? (
              <div className="item">
                <div className="noicon" style={{ display: "grid", placeItems: "center" }}>
                  <FileArchive size={18} />
                </div>
                <div className="grow stack-sm" style={{ gap: 2 }}>
                  <strong className="mono">{importFile.name}</strong>
                  <span className="hint num">{formatBytes(importFile.size)}</span>
                </div>
                <button
                  type="button"
                  className="btn small stone"
                  onClick={() => {
                    setImportFile(null);
                    if (importRef.current) importRef.current.value = "";
                  }}
                >
                  <X size={14} />
                  {t("common.remove")}
                </button>
              </div>
            ) : (
              <div className="row">
                <button type="button" className="btn stone" onClick={() => importRef.current?.click()}>
                  <Upload size={15} />
                  {t("newServer.importPick")}
                </button>
                <span className="hint">{t("newServer.importHint")}</span>
              </div>
            )}
          </div>

          <div className="row">
            <button type="button" className="btn stone" onClick={() => setStep(1)}>
              {t("common.back")}
            </button>
            <div className="spacer" />
            <button type="submit" className="btn big" disabled={!name.trim() || valheimPassBad}>
              {t("common.next")} <ArrowRight size={16} />
            </button>
          </div>
        </form>
      )}

      {step === 3 && (
        <div className="panel stack">
          <h2>{t("newServer.sizeTitle")}</h2>
          <label className="field">
            {t("newServer.playersLabel")}
            <input
              id="new-players"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              autoFocus
              placeholder={t("newServer.playersPlaceholder")}
              value={players}
              onChange={(e) => setPlayers(e.target.value.replace(/\D/g, "").slice(0, 3))}
            />
            <span className="hint">{t("newServer.playersHint")}</span>
          </label>
          <div className="field">
            {t("newServer.sizeLabel")}
            <div className="choices">
              {(["small", "medium", "large"] as Size[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  className="choice"
                  aria-pressed={size === s}
                  onClick={() => pickSize(s)}
                  disabled={overheadForType(type, sizes[s]) > (limits?.memoryMB || Infinity)}
                >
                  <b>{t(`newServer.size.${s}`)}</b>
                  <small>{t("newServer.memoryOf", { mem: formatMB(sizes[s]) })}</small>
                </button>
              ))}
            </div>
          </div>
          {game === "minecraft" && mcKind === "mods" && <p className="hint">{t("newServer.modsMemoryHint")}</p>}
          {showStorage && storageInfo && (
            <div className="field">
              {t("storage.where")}
              <StoragePicker info={storageInfo} value={where} onChange={setStorage} />
            </div>
          )}
          {type === "FOLIA" && <p className="hint">{t("newServer.foliaHint")}</p>}
          <div className="field">
            {t("newServer.backupsLabel")}
            <div className="choices">
              <button type="button" className="choice" aria-pressed={backups} onClick={() => setBackups(true)}>
                <b>{t("newServer.backupsOn")}</b>
                <small>{t("newServer.backupsOnText")}</small>
              </button>
              <button type="button" className="choice" aria-pressed={!backups} onClick={() => setBackups(false)}>
                <b>{t("newServer.backupsOff")}</b>
                <small>{t("newServer.backupsOffText")}</small>
              </button>
            </div>
          </div>
          <Expert>
            <label className="field">
              <span className="row">
                {t("server.memory")} <span className="spacer" />
                <span className="num">{formatMB(memoryMB)}</span>
              </span>
              <input
                id="new-mem"
                type="range"
                min={minMem}
                max={Math.max(minMem, maxMem)}
                step={256}
                value={memoryMB}
                onChange={(e) => setMemoryMB(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span className="row">
                {t("server.cpu")} <span className="spacer" />
                <span className="num">{t("limits.cores", { count: cpus })}</span>
              </span>
              <input id="new-cpu" type="range" min={0.5} max={maxCpu} step={0.5} value={cpus} onChange={(e) => setCpus(Number(e.target.value))} />
            </label>
            <label className="field">
              {t("server.port")}
              <input id="new-port" inputMode="numeric" placeholder={t("newServer.portAuto")} value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} />
            </label>
          </Expert>
          {overBudget && <p className="hint">{t("newServer.overBudget", { limit: formatMB(limits?.memoryMB ?? 0) })}</p>}
          {isMinecraft(type) && (
            <p className="hint">
              {t("newServer.eulaPrefix")}{" "}
              <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">
                {t("newServer.eula")}
              </a>
              .
            </p>
          )}
          {!worldStep && feedbackPanel}
          <div className="row" hidden={busy}>
            <button className="btn stone" onClick={() => setStep(2)}>
              {t("common.back")}
            </button>
            <div className="spacer" />
            {worldStep ? (
              <button className="btn big" disabled={!playersOk} onClick={() => setStep(4)}>
                {t("common.next")} <ArrowRight size={16} />
              </button>
            ) : (
              <button className="btn big" disabled={busy || !playersOk} onClick={create}>
                {t("newServer.create")}
              </button>
            )}
          </div>
        </div>
      )}

      {step === 4 && worldStep && (
        <div className="panel stack">
          <h2>{t("chunky.title")}</h2>
          <p>{t("chunky.text")}</p>
          <div className="choices">
            <button type="button" className="choice" aria-pressed={chunky === true} onClick={() => setChunky(true)}>
              <b>{t("chunky.yes")}</b>
              <small>{t("chunky.yesText")}</small>
            </button>
            <button type="button" className="choice" aria-pressed={chunky === false} onClick={() => setChunky(false)}>
              <b>{t("chunky.no")}</b>
              <small>{t("chunky.noText")}</small>
            </button>
          </div>
          {chunky && <ChunkyPlanner type={type} cpus={cpus} storage={where} radius={radius} onChange={setRadius} />}
          {feedbackPanel}
          <div className="row" hidden={busy}>
            <button className="btn stone" onClick={() => setStep(3)}>
              {t("common.back")}
            </button>
            <div className="spacer" />
            <button className="btn big" disabled={busy || chunky === null || (chunky && !radius)} onClick={create}>
              {t("newServer.create")}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
