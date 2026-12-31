import Docker from "dockerode";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { CONTAINER_PREFIX, IS_WINDOWS, PLAYIT_IMAGE } from "./config.js";
import { dockerSpec } from "./games.js";
import { plainText } from "./minecraft.js";
import { containerMemoryMB } from "./resources.js";
import type { Runtime, ServerStage, ServerStats, ServerStatus, StartOptions } from "./runtime.js";
import type { ServerConfig } from "./store.js";

export type { ServerStats, ServerStatus } from "./runtime.js";

export const containerName = (id: string) => `${CONTAINER_PREFIX}srv-${id}`;
const AGENT_CONTAINER = `${CONTAINER_PREFIX}playit`;

export class DockerManager implements Runtime {
  readonly kind = "docker" as const;
  readonly mapsPorts = true;
  docker: Docker;
  /** Image pulls in progress, by server id, with a 0-100 progress estimate. */
  pulling = new Map<string, number>();
  /** Current lifecycle stage while preparing/pulling/creating/starting/stopping. */
  stage = new Map<string, ServerStage>();
  stopping = new Set<string>();

  constructor(docker?: Docker) {
    // Docker Desktop on Windows listens on a named pipe instead of a Unix socket.
    this.docker = docker ?? new Docker({ socketPath: process.env.DOCKER_SOCKET ?? (IS_WINDOWS ? "//./pipe/docker_engine" : "/var/run/docker.sock") });
  }

  async info() {
    return this.docker.info() as Promise<{ MemTotal: number; NCPU: number; ServerVersion: string }>;
  }

  async hasImage(ref: string) {
    try {
      await this.docker.getImage(ref).inspect();
      return true;
    } catch {
      return false;
    }
  }

  /** Pull an image, reporting smooth byte-level progress across layers. */
  async pull(ref: string, onProgress?: (pct: number) => void) {
    const stream = await this.docker.pull(ref);
    const layers = new Map<string, { current: number; total: number; done: boolean }>();
    await new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(
        stream,
        (err: Error | null) => (err ? reject(err) : resolve()),
        (ev: { id?: string; status?: string; progressDetail?: { current?: number; total?: number } }) => {
          if (!ev.id || !ev.status) return;
          const prev = layers.get(ev.id) ?? { current: 0, total: 0, done: false };
          if (/Pulling fs layer|Waiting|Downloading|Extracting/.test(ev.status)) {
            const total = ev.progressDetail?.total ?? prev.total;
            const current = ev.progressDetail?.current ?? prev.current;
            layers.set(ev.id, { current: Math.min(current, total || current), total, done: prev.done });
          }
          if (/Pull complete|Already exists/.test(ev.status)) {
            layers.set(ev.id, { current: prev.total || 1, total: prev.total || 1, done: true });
          }
          if (!layers.size) return;
          let sum = 0;
          for (const l of layers.values()) {
            if (l.done) sum += 1;
            else if (l.total > 0) sum += Math.min(0.98, l.current / l.total);
          }
          onProgress?.(Math.min(99, Math.round((sum / layers.size) * 100)));
        },
      );
    });
    onProgress?.(100);
  }

  container(id: string) {
    return this.docker.getContainer(containerName(id));
  }

  async inspect(id: string) {
    try {
      return await this.container(id).inspect();
    } catch {
      return null;
    }
  }

  async status(id: string): Promise<ServerStatus> {
    if (this.pulling.has(id)) return "downloading";
    const stg = this.stage.get(id);
    if (stg === "preparing" || stg === "creating" || stg === "starting") return "starting";
    if (stg === "stopping") return "stopping";
    const info = await this.inspect(id);
    if (!info) return "offline";
    const st = info.State;
    if (st.Running) {
      if (this.stopping.has(id)) return "stopping";
      const health = st.Health?.Status;
      return !health || health === "healthy" ? "online" : "starting";
    }
    if (st.ExitCode && st.ExitCode !== 0 && st.ExitCode !== 143 && !this.stopping.has(id)) return "crashed";
    return "offline";
  }

  async isRunning(id: string) {
    const info = await this.inspect(id);
    return Boolean(info?.State.Running);
  }

  /** Pull the latest Docker image for a server (used on new server creation and manual updates). */
  async pullLatest(s: ServerConfig) {
    const spec = dockerSpec(s);
    this.stage.set(s.id, "pulling");
    this.pulling.set(s.id, 0);
    try {
      await this.pull(spec.image, (p) => this.pulling.set(s.id, p));
    } finally {
      this.pulling.delete(s.id);
      if (this.stage.get(s.id) === "pulling") this.stage.delete(s.id);
    }
  }

  /** (Re)create the server container from its current configuration and start it. */
  async start(s: ServerConfig, opts?: StartOptions) {
    const spec = dockerSpec(s);
    this.stage.set(s.id, "preparing");
    try {
      if (spec.prepare) await spec.prepare();
      const local = await this.hasImage(spec.image);
      if (!local || opts?.pullLatest) {
        this.stage.set(s.id, "pulling");
        this.pulling.set(s.id, 0);
        try {
          await this.pull(spec.image, (p) => this.pulling.set(s.id, p));
        } catch (e) {
          // If offline and a local image already exists, keep using it.
          if (!local) throw e;
        } finally {
          this.pulling.delete(s.id);
        }
      }
      this.stage.set(s.id, "creating");
      await this.remove(s.id);
      const memBytes = containerMemoryMB(s.memoryMB, s.type) * 1024 * 1024;
      const c = await this.docker.createContainer({
        name: containerName(s.id),
        Image: spec.image,
        ...(spec.user ? { User: spec.user } : {}),
        Env: Object.entries(spec.env).map(([k, v]) => `${k}=${v}`),
        Labels: { "zimamc.server": s.id, "zimamc.name": s.name, "zimamc.type": s.type },
        ExposedPorts: spec.exposedPorts,
        Tty: false,
        OpenStdin: true,
        HostConfig: {
          Binds: spec.binds,
          PortBindings: spec.portBindings,
          ...(spec.capAdd ? { CapAdd: spec.capAdd } : {}),
          Memory: memBytes,
          MemorySwap: memBytes,
          NanoCpus: Math.round(s.cpus * 1e9),
          // Give ZimaMC UI/API (and ZimaOS) priority when the host is busy;
          // game servers still use 100% of idle CPU when nothing else contends.
          CpuShares: 512,
          OomScoreAdj: 300,
          // Retry a crash a few times, then stay down so the UI can show "crashed".
          // Starting after a reboot is handled by ZimaMC itself (autoStart).
          RestartPolicy: { Name: "on-failure", MaximumRetryCount: 3 },
          LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
        },
      });
      this.stage.set(s.id, "starting");
      await c.start();
    } finally {
      this.stage.delete(s.id);
    }
  }

  /** Change a running container's CPU cap without restarting it. */
  async setCpus(id: string, cpus: number) {
    const info = await this.inspect(id);
    const nano = Math.round(cpus * 1e9);
    if (!info?.State.Running || info.HostConfig.NanoCpus === nano) return;
    await this.container(id).update({ NanoCpus: nano });
  }

  async stop(id: string) {
    this.stopping.add(id);
    try {
      // itzg's image saves the world and shuts down cleanly on SIGTERM.
      await this.container(id).stop({ t: 90 });
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode !== 304 && (e as { statusCode?: number }).statusCode !== 404) throw e;
    } finally {
      this.stopping.delete(id);
    }
  }

  async kill(id: string) {
    try {
      await this.container(id).kill();
    } catch {
      /* already stopped */
    }
  }

  async remove(id: string) {
    try {
      await this.container(id).remove({ force: true });
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode !== 404) throw e;
    }
  }

  async stats(id: string): Promise<ServerStats | null> {
    try {
      const st = (await this.container(id).stats({ stream: false })) as unknown as {
        cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage: number; online_cpus?: number };
        precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage: number };
        memory_stats: { usage?: number; limit?: number; stats?: { cache?: number; inactive_file?: number } };
      };
      const cpuDelta = st.cpu_stats.cpu_usage.total_usage - st.precpu_stats.cpu_usage.total_usage;
      const sysDelta = st.cpu_stats.system_cpu_usage - st.precpu_stats.system_cpu_usage;
      const ncpu = st.cpu_stats.online_cpus ?? 1;
      const cpuPercent = sysDelta > 0 ? (cpuDelta / sysDelta) * ncpu * 100 : 0;
      const cache = st.memory_stats.stats?.inactive_file ?? st.memory_stats.stats?.cache ?? 0;
      const used = Math.max(0, (st.memory_stats.usage ?? 0) - cache);
      return {
        cpuPercent: Math.round(cpuPercent * 10) / 10,
        memoryMB: Math.round(used / 1024 / 1024),
        memoryLimitMB: Math.round((st.memory_stats.limit ?? 0) / 1024 / 1024),
      };
    } catch {
      return null;
    }
  }

  /** Run a command in the server container and return its output. */
  async exec(id: string, cmd: string[]): Promise<string> {
    const ex = await this.container(id).exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true });
    const stream = await ex.start({ hijack: true, stdin: false });
    const out = new PassThrough();
    const chunks: Buffer[] = [];
    out.on("data", (c: Buffer) => chunks.push(c));
    this.docker.modem.demuxStream(stream, out, out);
    await new Promise<void>((resolve, reject) => {
      stream.on("end", resolve);
      stream.on("error", reject);
      setTimeout(resolve, 15_000);
    });
    return Buffer.concat(chunks).toString("utf8");
  }

  /** Send a console command through RCON (the image ships a preconfigured rcon-cli). */
  async rcon(id: string, command: string) {
    const out = await this.exec(id, ["rcon-cli", command]);
    return plainText(out);
  }

  /** Stream the container's log (stdout + stderr) as text. */
  async logs(id: string, tail: number): Promise<Readable> {
    const raw = (await this.container(id).logs({
      follow: true,
      stdout: true,
      stderr: true,
      tail,
    })) as unknown as Readable;
    const out = new PassThrough();
    this.docker.modem.demuxStream(raw, out, out);
    raw.on("end", () => out.end());
    raw.on("error", (e) => out.destroy(e));
    out.on("close", () => (raw as Readable & { destroy?: () => void }).destroy?.());
    return out;
  }

  /** The last lines of the container's log as text (no following). */
  async logTail(id: string, tail: number): Promise<string> {
    const raw = (await this.container(id).logs({ follow: false, stdout: true, stderr: true, tail })) as unknown as Buffer;
    return demux(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw)));
  }

  /** Run the playit agent next to the Minecraft servers (host network, so it reaches their ports). */
  async startAgent(secretKey: string) {
    if (!(await this.hasImage(PLAYIT_IMAGE))) await this.pull(PLAYIT_IMAGE);
    await this.removeAgent();
    const c = await this.docker.createContainer({
      name: AGENT_CONTAINER,
      Image: PLAYIT_IMAGE,
      Env: [`SECRET_KEY=${secretKey}`],
      Labels: { "zimamc.role": "playit" },
      HostConfig: { NetworkMode: "host", RestartPolicy: { Name: "unless-stopped" } },
    });
    await c.start();
  }

  async agentRunning() {
    try {
      return (await this.docker.getContainer(AGENT_CONTAINER).inspect()).State.Running;
    } catch {
      return false;
    }
  }

  async removeAgent() {
    try {
      await this.docker.getContainer(AGENT_CONTAINER).remove({ force: true });
    } catch {
      /* not there */
    }
  }

  /** Every container ZimaMC created, including ones whose server no longer exists. */
  async listManaged() {
    return this.docker.listContainers({ all: true, filters: { label: ["zimamc.server"] } });
  }
}

/** Docker's log format without a TTY: 8-byte frame headers (stream, 0, 0, 0, size) before each chunk. */
export function demux(buf: Buffer) {
  const parts: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length && buf[i] <= 2 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 0) {
    const size = buf.readUInt32BE(i + 4);
    parts.push(buf.subarray(i + 8, i + 8 + size));
    i += 8 + size;
  }
  // Not multiplexed (or trailing garbage): keep the rest as it is.
  if (i < buf.length) parts.push(buf.subarray(i));
  return Buffer.concat(parts).toString("utf8");
}
