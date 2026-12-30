import { Check, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Server, ServerStage } from "../api";
import { useApp } from "../ui";
import { inTransition } from "../useServers";

type Activity = Pick<Server, "status" | "stage" | "downloadProgress">;

export function stageOf(server: Activity): ServerStage {
  if (server.status === "stopping") return "stopping";
  return server.stage ?? (server.status === "downloading" ? "pulling" : "starting");
}

export function ProgressBar({ label, value }: { label: string; value?: number }) {
  return (
    <div className="activity-track" role="progressbar" aria-label={label} aria-valuenow={value}>
      <span style={value === undefined ? undefined : { width: `${value}%` }} />
    </div>
  );
}

export function ServerActivity({ server, compact, updating }: {
  server: Activity;
  compact?: boolean;
  updating?: "online" | "offline";
}) {
  const { t } = useTranslation();
  const { system } = useApp();
  if (!inTransition(server)) return null;

  const stage = stageOf(server);
  const native = system?.runtime === "native";
  const steps: ServerStage[] = stage === "stopping" ? ["stopping"]
    : updating === "offline" ? ["pulling"]
    : native ? ["preparing", "pulling", "starting"]
    : ["preparing", "pulling", "creating", "starting"];
  const pct = server.downloadProgress && server.downloadProgress > 0
    ? Math.min(100, server.downloadProgress) : undefined;
  const detail = stage === "pulling" && updating ? `update_${updating}`
    : stage === "pulling" && native ? "files" : stage;
  const label = t(`activity.title.${stage === "pulling" && native ? "files" : stage}`);

  return (
    <section className={compact ? "activity compact" : "activity"} aria-label={t("activity.label")}>
      <div className="row">
        <LoaderCircle className="spin" size={16} aria-hidden="true" />
        <strong role="status">{label}</strong>
        {pct !== undefined && <b className="num">{pct} %</b>}
      </div>
      <ProgressBar label={label} value={pct} />
      {!compact && (
        <>
          {steps.length > 1 && (
            <ol className="activity-steps">
              {steps.map((step, index) => {
                const done = index < steps.indexOf(stage);
                return (
                  <li key={step} aria-current={step === stage ? "step" : undefined} className={done ? "done" : ""}>
                    <span>{done ? <Check size={12} /> : index + 1}</span>{t(`activity.steps.${step}`)}
                  </li>
                );
              })}
            </ol>
          )}
          <p className="muted">{t(`activity.detail.${detail}`)}</p>
        </>
      )}
    </section>
  );
}
