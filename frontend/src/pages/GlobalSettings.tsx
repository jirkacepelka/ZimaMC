import { Check, Gauge, LockKeyhole, Monitor, Moon, Network, Palette, Sun } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatMB, post, put, type ColorSchemePref } from "../api";
import { LimitsEditor } from "../components/LimitsEditor";
import { BackupsStoragePanel } from "../components/StoragePanel";
import { THEMES, type Appearance } from "../theme";
import { Expert, useAction, useApp } from "../ui";

type Props = Appearance & { onAppearanceChange: (next: Appearance) => void };

const modes = { system: Monitor, light: Sun, dark: Moon };

export default function GlobalSettings({ theme, colorScheme, onAppearanceChange }: Props) {
  const { t } = useTranslation();
  const { system, reloadSystem } = useApp();
  const [run, busy] = useAction();
  const [limits, setLimits] = useState(system?.settings.limits ?? { memoryMB: 0, cpus: 0 });
  const [upnp, setUpnp] = useState(system?.settings.network.upnp ?? true);
  const [lanIp, setLanIp] = useState(system?.settings.network.lanIp ?? "");
  const [publicIp, setPublicIp] = useState(system?.settings.network.publicIp ?? "");
  const [pw, setPw] = useState({ current: "", next: "", again: "" });
  const [pwError, setPwError] = useState("");

  if (!system) return <main />;

  return (
    <main className="narrow settings">
      <h1>{t("global.title")}</h1>

      <div className="panel stack">
        <h2><Palette size={18} />{t("global.appearanceTitle")}</h2>
        <p className="muted">{t("global.appearanceText")}</p>
        <div className="theme-grid">
          {THEMES.map((item) => (
            <button
              key={item.id}
              type="button"
              className="theme-card"
              aria-pressed={theme === item.id}
              onClick={() => onAppearanceChange({ theme: item.id, colorScheme })}
            >
              <span className={`theme-swatch ${item.id}`} style={{ background: item.preview.bg, color: item.preview.accent }}>
                <span className="theme-swatch-side" style={{ background: item.preview.sidebar }}>
                  <i /><i /><i />
                </span>
                <span className="theme-swatch-main">
                  <i /><i />
                  <span style={{ background: item.preview.panel }} />
                  <span style={{ background: item.preview.panel }} />
                </span>
              </span>
              <span className="theme-label">
                {theme === item.id && <Check size={16} />}
                <strong>{t(`themes.${item.id}.name`)}</strong>
                <span className="hint">{t(`themes.${item.id}.text`)}</span>
              </span>
            </button>
          ))}
        </div>

        {theme === "zimaos" && (
          <div className="mode-row">
            <strong>{t("global.colorSchemeLabel")}</strong>
            <div className="segmented" role="group" aria-label={t("global.colorSchemeLabel")}>
              {(Object.keys(modes) as ColorSchemePref[]).map((mode) => {
                const Icon = modes[mode];
                return (
                  <button
                    key={mode}
                    type="button"
                    title={t(`colorSchemes.${mode}.text`)}
                    aria-pressed={colorScheme === mode}
                    onClick={() => onAppearanceChange({ theme, colorScheme: mode })}
                  >
                    <Icon size={15} />{t(`colorSchemes.${mode}.name`)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="panel stack">
        <h2><Gauge size={18} />{t("global.limitsTitle")}</h2>
        <p className="muted">{t("global.limitsText")}</p>
        <LimitsEditor host={system.host} value={limits} onChange={setLimits} />
        <p className="hint">{t("global.reservedNow", { mem: formatMB(system.usage.reserved.memoryMB) })}</p>
        <div className="row">
          <button className="link" onClick={() => setLimits(system.suggestedLimits)}>
            {t("global.suggested")}
          </button>
          <div className="spacer" />
          <button className="btn" disabled={busy} onClick={() => run(() => put("/api/settings", { limits }), t("common.saved")).then(reloadSystem)}>
            {t("common.save")}
          </button>
        </div>
      </div>

      <BackupsStoragePanel />

      <div className="panel stack">
        <h2><Network size={18} />{t("global.networkTitle")}</h2>
        <label className="check">
          <input type="checkbox" checked={upnp} onChange={(e) => setUpnp(e.target.checked)} />
          {t("global.upnp")}
        </label>
        <p className="hint">{t("global.upnpHint")}</p>
        <Expert>
          <label className="field">
            {t("global.lanIp")}
            <input id="g-lan" value={lanIp} placeholder={t("global.auto")} onChange={(e) => setLanIp(e.target.value.trim())} />
          </label>
          <label className="field">
            {t("global.publicIp")}
            <input id="g-pub" value={publicIp} placeholder={t("global.auto")} onChange={(e) => setPublicIp(e.target.value.trim())} />
          </label>
        </Expert>
        <div className="row">
          <div className="spacer" />
          <button
            className="btn"
            disabled={busy}
            onClick={() => run(() => put("/api/settings", { network: { upnp, lanIp, publicIp } }), t("common.saved")).then(reloadSystem)}
          >
            {t("common.save")}
          </button>
        </div>
      </div>

      <form
        className="panel stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setPwError("");
          if (pw.next !== pw.again) return setPwError(t("setup.mismatch"));
          const r = await run(() => post("/api/password", { current: pw.current, next: pw.next }), t("global.passwordChanged"));
          if (r) setPw({ current: "", next: "", again: "" });
        }}
      >
        <h2><LockKeyhole size={18} />{t("global.passwordTitle")}</h2>
        <div className="grid2">
          <label className="field">
            {t("global.currentPassword")}
            <input id="pw-cur" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </label>
          <label className="field">
            {t("global.newPassword")}
            <input id="pw-new" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </label>
          <label className="field">
            {t("setup.passwordAgain")}
            <input id="pw-again" type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} />
          </label>
        </div>
        {pwError && <p className="error-text">{pwError}</p>}
        <div className="row">
          <div className="spacer" />
          <button className="btn" disabled={busy || !pw.current || !pw.next}>
            {t("global.changePassword")}
          </button>
        </div>
      </form>

      <p className="hint">
        ZimaMC {system.version} ·{" "}
        <a href="https://github.com/jirkacepelka/ZimaMC" target="_blank" rel="noreferrer">
          GitHub
        </a>{" "}
        · {t("global.addLanguage")}
      </p>
    </main>
  );
}
