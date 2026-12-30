import { ExternalLink, Link2, LoaderCircle, Puzzle, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, del, formatBytes, get, post } from "../../api";
import { Confirm, useAction, useErrorText, useToast } from "../../ui";
import type { ServerTabProps } from "../ServerPage";

interface WasmPlugin {
  name: string;
  size: number;
  modified: string;
}

export default function PumpkinPlugins({ server }: ServerTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorText = useErrorText();
  const [run, busy] = useAction();
  const [plugins, setPlugins] = useState<WasmPlugin[] | null>(null);
  const [url, setUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    const r = await get<{ plugins: WasmPlugin[] }>(`/api/servers/${server.id}/pumpkin-plugins`).catch(() => null);
    if (r) setPlugins(r.plugins);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id]);

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append("file", f);
      const res = await fetch(`/api/servers/${server.id}/pumpkin-plugins/upload`, {
        method: "POST",
        credentials: "same-origin",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(data.error ?? "internal", data.params ?? {}, res.status);
      toast(data.restartNeeded ? `${t("pumpkin.uploaded")} ${t("plugins.restartNeeded")}` : t("pumpkin.uploaded"));
      await load();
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
    const r = await run(() => post<{ fileName: string; restartNeeded: boolean }>(`/api/servers/${server.id}/pumpkin-plugins/url`, { url: trimmed }));
    if (r) {
      setUrl("");
      toast(r.restartNeeded ? `${t("plugins.installed", { name: r.fileName })} ${t("plugins.restartNeeded")}` : t("plugins.installed", { name: r.fileName }));
      await load();
    }
  };

  return (
    <div className="stack">
      <div className="panel stack">
        <div className="row">
          <div className="stack-sm" style={{ flex: 1, minWidth: 0 }}>
            <h2>{t("pumpkin.title")}</h2>
            <p className="muted">{t("pumpkin.intro")}</p>
          </div>
          <a className="btn stone" href="https://market.pumpkinmc.org" target="_blank" rel="noreferrer">
            <ExternalLink size={15} />
            {t("pumpkin.market")}
          </a>
        </div>

        <div className="row">
          <input
            ref={fileRef}
            type="file"
            accept=".wasm"
            multiple
            hidden
            onChange={(e) => void uploadFiles(e.target.files)}
          />
          <button type="button" className="btn" disabled={uploading || busy} onClick={() => fileRef.current?.click()}>
            {uploading ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}
            {uploading ? t("files.uploading") : t("pumpkin.upload")}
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
            placeholder={t("pumpkin.urlPlaceholder")}
            aria-label={t("pumpkin.urlLabel")}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn stone" disabled={busy || uploading || !url.trim()}>
            {busy ? <LoaderCircle className="spin" size={15} /> : <Link2 size={15} />}
            {t("pumpkin.installUrl")}
          </button>
        </form>
        <p className="hint">{t("pumpkin.hint")}</p>
      </div>

      <div className="panel stack">
        <h2>{t("pumpkin.installedTitle")}</h2>
        {plugins === null ? (
          <p className="loading-text">{t("common.loading")}</p>
        ) : plugins.length === 0 ? (
          <p className="muted">{t("pumpkin.none")}</p>
        ) : (
          <div className="list">
            {plugins.map((p) => (
              <div key={p.name} className="item">
                <div className="noicon" style={{ display: "grid", placeItems: "center" }}>
                  <Puzzle size={18} />
                </div>
                <div className="grow stack-sm" style={{ gap: 2 }}>
                  <strong>{p.name}</strong>
                  <span className="hint num">
                    {formatBytes(p.size)} · {new Date(p.modified).toLocaleString()}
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

      {removing && (
        <Confirm
          title={t("plugins.removeTitle", { name: removing })}
          text={t("plugins.removeText")}
          confirmLabel={t("common.remove")}
          danger
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            const r = await run(() => del<{ ok: boolean; restartNeeded: boolean }>(`/api/servers/${server.id}/pumpkin-plugins?file=${encodeURIComponent(removing)}`));
            if (r) {
              if (r.restartNeeded) toast(t("plugins.restartNeeded"));
              await load();
            }
          }}
        />
      )}
    </div>
  );
}
