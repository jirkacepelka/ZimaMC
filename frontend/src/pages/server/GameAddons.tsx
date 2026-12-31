import { Download, ExternalLink, Folder, Link2, LoaderCircle, Puzzle, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, del, formatBytes, get, post } from "../../api";
import { compact } from "../../components/ProjectDetails";
import { Confirm, useAction, useErrorText, useToast } from "../../ui";
import type { ServerTabProps } from "../ServerPage";

interface InstalledAddon {
  name: string;
  dir: boolean;
  size: number;
  modified: string;
}

interface AddonSpec {
  dir: string;
  extensions: string[];
  sourceName: string;
  sourceUrl: string;
  kind: "plugins" | "mods";
}

interface AddonItem {
  id: string;
  title: string;
  author: string;
  description: string;
  iconUrl?: string;
  downloads?: number;
  version?: string;
  downloadUrl?: string;
  homepageUrl?: string;
  categories?: string[];
  fileName?: string;
}

export default function GameAddons({ server }: ServerTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorText = useErrorText();
  const [run, busy] = useAction();

  const [spec, setSpec] = useState<AddonSpec | null>(null);
  const [installed, setInstalled] = useState<InstalledAddon[] | null>(null);
  const [url, setUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [items, setItems] = useState<AddonItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [installingId, setInstallingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const word = spec?.kind ?? (server.type === "VALHEIM" || server.type === "FACTORIO" ? "mods" : "plugins");
  const isGitHub = server.type === "PUMPKIN" || server.type === "TERRARIA";
  const valheimNoBepInEx = server.type === "VALHEIM" && !server.gameOptions?.bepinex;

  const loadInstalled = async () => {
    const r = await get<{ spec: AddonSpec; installed: InstalledAddon[] }>(`/api/servers/${server.id}/addons`).catch(() => null);
    if (r) {
      setSpec(r.spec);
      setInstalled(r.installed);
    }
  };

  const search = async (query: string) => {
    setSearching(true);
    setSearchError("");
    try {
      const r = await get<{ items: AddonItem[] }>(`/api/servers/${server.id}/addons/search?q=${encodeURIComponent(query)}`);
      setItems(r.items);
    } catch (e) {
      setSearchError(errorText(e));
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    void loadInstalled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id]);

  useEffect(() => {
    const h = setTimeout(() => void search(q), 350);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, server.id]);

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append("file", f);
      const res = await fetch(`/api/servers/${server.id}/addons/upload`, {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(data.error ?? "internal", data.params ?? {}, res.status);
      toast(data.restartNeeded ? `${t("addons.uploaded")} ${t("plugins.restartNeeded")}` : t("addons.uploaded"));
      await loadInstalled();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const installUrl = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    const r = await run(() =>
      post<{ fileName: string; restartNeeded: boolean }>(`/api/servers/${server.id}/addons/install`, { url: trimmed }),
    );
    if (r) {
      setUrl("");
      toast(r.restartNeeded ? `${t("plugins.installed", { name: r.fileName })} ${t("plugins.restartNeeded")}` : t("plugins.installed", { name: r.fileName }));
      await loadInstalled();
    }
  };

  const installItem = async (item: AddonItem) => {
    setInstallingId(item.id);
    const body = item.downloadUrl
      ? { url: item.downloadUrl, fileName: item.fileName }
      : isGitHub
        ? { repo: item.id, fileName: item.fileName }
        : null;
    if (!body) {
      setInstallingId(null);
      return;
    }
    const r = await run(() => post<{ fileName: string; restartNeeded: boolean }>(`/api/servers/${server.id}/addons/install`, body));
    setInstallingId(null);
    if (r) {
      toast(r.restartNeeded ? `${t("plugins.installed", { name: item.title })} ${t("plugins.restartNeeded")}` : t("plugins.installed", { name: item.title }));
      await loadInstalled();
    }
  };

  const acceptExt = spec?.extensions.join(",") ?? ".zip,.dll,.wasm";

  return (
    <div className="stack">
      {valheimNoBepInEx && (
        <div className="notice warn">{t("addons.valheimBepinexWarn")}</div>
      )}

      {/* Installed */}
      <div className="panel stack">
        <div className="row">
          <h2>{t(`plugins.installedTitle.${word}`)}</h2>
          <div className="spacer" />
          {spec && (
            <a className="btn small stone" href={spec.sourceUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={14} />
              {spec.sourceName}
            </a>
          )}
        </div>
        {installed === null ? (
          <p className="loading-text">{t("common.loading")}</p>
        ) : installed.length === 0 ? (
          <p className="muted">{t(`plugins.none.${word}`)}</p>
        ) : (
          <div className="list">
            {installed.map((p) => (
              <div key={p.name} className="item">
                <div className="noicon" style={{ display: "grid", placeItems: "center" }}>
                  {p.dir ? <Folder size={18} /> : <Puzzle size={18} />}
                </div>
                <div className="grow stack-sm" style={{ gap: 2 }}>
                  <strong className="mono">{p.name}</strong>
                  <span className="hint num">
                    {p.dir ? t("addons.folder") : formatBytes(p.size)} · {new Date(p.modified).toLocaleString()}
                  </span>
                </div>
                <button className="btn small danger" disabled={busy} onClick={() => setRemoving(p.name)}>
                  <Trash2 size={14} />
                  {t("common.remove")}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Install from URL or Upload */}
      <div className="panel stack">
        <div className="row">
          <div className="stack-sm" style={{ flex: 1, minWidth: 0 }}>
            <h2>{t("addons.directTitle")}</h2>
            <p className="hint">{t("addons.directHint", { exts: acceptExt, dir: spec?.dir ?? "plugins" })}</p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept={acceptExt}
            multiple
            hidden
            onChange={(e) => void uploadFiles(e.target.files)}
          />
          <button type="button" className="btn stone" disabled={uploading || busy} onClick={() => fileRef.current?.click()}>
            {uploading ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}
            {uploading ? t("files.uploading") : t("addons.uploadFile", { exts: acceptExt })}
          </button>
        </div>

        <form
          className="cmd"
          onSubmit={(e) => {
            e.preventDefault();
            void installUrl();
          }}
        >
          <input
            type="url"
            value={url}
            placeholder={t("addons.urlPlaceholder")}
            aria-label={t("addons.urlLabel")}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn" disabled={busy || uploading || !url.trim()}>
            {busy ? <LoaderCircle className="spin" size={15} /> : <Link2 size={15} />}
            {t("addons.installUrl")}
          </button>
        </form>
      </div>

      {/* Live Browser */}
      <div className="panel stack">
        <div className="row">
          <h2>{t(`plugins.findTitle.${word}`)}</h2>
          <div className="spacer" />
          {spec && <span className="hint">{t("addons.sourceLabel", { source: spec.sourceName })}</span>}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Search size={16} className="muted" />
          <input
            id="addon-search"
            type="search"
            style={{ flex: 1 }}
            placeholder={t(`plugins.searchPlaceholder.${word}`)}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {server.type === "FACTORIO" && <p className="hint">{t("addons.factorioHint")}</p>}
        {searchError && <p className="error-text">{searchError}</p>}
        {searching && !items && <p className="loading-text">{t("common.loading")}</p>}
        {items && items.length === 0 && <p className="muted">{t("plugins.noResults")}</p>}
        {items && items.length > 0 && (
          <div className="list">
            {items.map((item) => {
              const canInstall = Boolean(item.downloadUrl || isGitHub);
              return (
                <div className="item" key={item.id}>
                  {item.iconUrl ? <img src={item.iconUrl} alt="" loading="lazy" /> : <span className="noicon" />}
                  <div className="grow stack-sm" style={{ gap: 4 }}>
                    <div>
                      <b>{item.title}</b>{" "}
                      <span className="hint">{t("plugins.by", { author: item.author })}</span>
                      {item.version && <span className="tag small" style={{ marginLeft: 6 }}>v{item.version}</span>}
                    </div>
                    {item.description && <div className="hint">{item.description}</div>}
                    <div className="chips" style={{ gap: 6 }}>
                      {item.categories?.map((cat) => (
                        <span key={cat} className="tag small">{cat}</span>
                      ))}
                      {item.downloads !== undefined && (
                        <span className="hint">
                          {isGitHub
                            ? `★ ${compact(item.downloads)}`
                            : t("plugins.downloads", { n: compact(item.downloads) })}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    {item.homepageUrl && (
                      <a className="btn small stone" href={item.homepageUrl} target="_blank" rel="noreferrer" title={t("addons.openPage")}>
                        <ExternalLink size={14} />
                      </a>
                    )}
                    {canInstall && (
                      <button
                        className="btn small"
                        disabled={installingId !== null || busy}
                        onClick={() => void installItem(item)}
                      >
                        {installingId === item.id ? (
                          <LoaderCircle className="spin" size={14} />
                        ) : (
                          <Download size={14} />
                        )}
                        {installingId === item.id ? t("plugins.installing") : t("plugins.install")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {removing && (
        <Confirm
          title={t("plugins.removeTitle", { name: removing })}
          text={t("plugins.removeText")}
          confirmLabel={t("common.remove")}
          danger
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            const r = await run(() => del<{ ok: boolean; restartNeeded: boolean }>(`/api/servers/${server.id}/addons?file=${encodeURIComponent(removing)}`));
            if (r) {
              if (r.restartNeeded) toast(t("plugins.restartNeeded"));
              await loadInstalled();
            }
          }}
        />
      )}
    </div>
  );
}
