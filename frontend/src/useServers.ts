import { useRef, useState } from "react";
import { ApiError, get, post, type Server } from "./api";
import { useAction, usePoll } from "./ui";

type Action = "start" | "stop" | "restart" | "kill" | "update-image";

export function inTransition({ status }: Pick<Server, "status">) {
  return status === "starting" || status === "downloading" || status === "stopping";
}

function optimistic(server: Server, action?: Action): Server {
  if (!action) return server;
  const base = { ...server, downloadProgress: undefined };
  if (action === "start") return { ...base, status: "starting", stage: "preparing" };
  if (action === "update-image") return { ...base, status: "downloading", stage: "pulling" };
  return { ...base, status: "stopping", stage: "stopping" };
}

/** Poll either one server or the dashboard, keeping each pending action local to its server. */
export function useServers(id?: string) {
  const [data, setData] = useState<Server[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [pending, setPending] = useState<Record<string, Action | undefined>>({});
  const [run] = useAction();
  const request = useRef(0);
  const applied = useRef(0);

  const reload = async () => {
    // A slow poll must not overwrite a newer response after an action.
    const seq = ++request.current;
    try {
      const next = id
        ? [(await get<{ server: Server }>(`/api/servers/${id}`)).server]
        : (await get<{ servers: Server[] }>("/api/servers")).servers;
      if (seq <= applied.current) return;
      applied.current = seq;
      setData(next);
      setError(null);
    } catch (e) {
      if (seq <= applied.current) return;
      applied.current = seq;
      setError(e instanceof ApiError ? e : new ApiError("offline"));
    }
  };

  const servers = data?.map((s) => optimistic(s, pending[s.id])) ?? null;
  usePoll(reload, servers?.some(inTransition) ? 1000 : 3000, [id]);

  const perform = async (serverId: string, action: Action) => {
    if (pending[serverId]) return;
    setPending((p) => ({ ...p, [serverId]: action }));
    await run(() => post(`/api/servers/${serverId}/${action}`));
    await reload();
    setPending((p) => ({ ...p, [serverId]: undefined }));
  };
  return { servers, pending, perform, reload, error };
}
