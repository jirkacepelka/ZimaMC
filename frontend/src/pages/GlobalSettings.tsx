import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatMB, post, put, type ColorSchemePref, type ThemeId } from "../api";
import { LimitsEditor } from "../components/LimitsEditor";
import { BackupsStoragePanel } from "../components/StoragePanel";
import { applyTheme, getStoredColorScheme, getStoredTheme, THEMES } from "../theme";
import { Expert, useAction, useApp } from "../ui";

export default function GlobalSettings() {
  const { t } = useTranslation();
  const { system, reloadSystem } = useApp();
  const [run, busy] = useAction();
  const [theme, setTheme] = useState<ThemeId>(() => system?.settings.theme ?? getStoredTheme());
  const [colorScheme, setColorScheme] = useState<ColorSchemePref>(() => system?.settings.colorScheme ?? getStoredColorScheme());
  const [limits, setLimits] = useState(system?.settings.limits ?? { memoryMB: 0, cpus: 0 });
  const [upnp, setUpnp] = useState(system?.settings.network.upnp ?? true);
  const [lanIp, setLanIp] = useState(system?.settings.network.lanIp ?? "");
  const [publicIp, setPublicIp] = useState(system?.settings.network.publicIp ?? "");
  const [pw, setPw] = useState({ current: "", next: "", again: "" });
  const [pwError, setPwError] = useState("");

  useEffect(() => {
    if (system) {
      setLimits(system.settings.limits);
      if (system.settings.theme) setTheme(system.settings.theme);
      if (system.settings.colorScheme) setColorScheme(system.settings.colorScheme);
    }
    // Only on first load; later polls must not overwrite what the user is editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(system)]);

  if (!system) return <main />;

  const selectTheme = async (next: ThemeId) => {
    setTheme(next);
    applyTheme(next, colorScheme);
    await put("/api/settings", { theme: next }).catch(() => {});
    await reloadSystem().catch(() => {});
  };

  const selectScheme = async (next: ColorSchemePref) => {
    setColorScheme(next);
    applyTheme(theme, next);
    await put("/api/settings", { colorScheme: next }).catch(() => {});
    await reloadSystem().catch(() => {});
  };

  return (
    <main className="narrow">
      <h1>{t("global.title")}</h1>

      <div className="panel stack">
        <h2>{t("global.appearanceTitle")}</h2>
        <p className="muted">{t("global.appearanceText")}</p>
        <div className="theme-grid">
          {THEMES.map((item) => (
            <button
              key={item.id}
              type="button"
              className="theme-card"
              aria-pressed={theme === item.id}
              onClick={() => void selectTheme(item.id)}
            >
              <div className="theme-swatch" style={{ background: item.preview.bg }}>
                <div className="theme-swatch-side" style={{ background: item.preview.sidebar }} />
                <div className="theme-swatch-main">
                  <div className="theme-swatch-card" style={{ background: item.preview.panel }} />
                  <div className="theme-swatch-pill" style={{ background: item.preview.accent }} />
                </div>
              </div>
              <div className="stack-sm" style={{ gap: 2 }}>
                <strong>{t(`themes.${item.id}.name`)}</strong>
                <span className="hint">{t(`themes.${item.id}.text`)}</span>
              </div>
            </button>
          ))}
        </div>

        {theme === "zimaos" && (
          <div className="stack-sm">
            <span style={{ fontWeight: 600, fontSize: 14 }}>{t("global.colorSchemeLabel")}</span>
            <div className="choices">
              {(["system", "light", "dark"] as ColorSchemePref[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="choice"
                  aria-pressed={colorScheme === mode}
                  onClick={() => void selectScheme(mode)}
                >
                  <b>{t(`colorSchemes.${mode}.name`)}</b>
                  <small>{t(`colorSchemes.${mode}.text`)}</small>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="panel stack">
        <h2>{t("global.limitsTitle")}</h2>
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
        <h2>{t("global.networkTitle")}</h2>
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
        <h2>{t("global.passwordTitle")}</h2>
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
