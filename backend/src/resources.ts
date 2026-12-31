import os from "node:os";
import fs from "node:fs";
import { metaFor } from "./games.js";
import { HttpError, type ServerConfig, type ServerType, type Settings } from "./store.js";

/** Memory the container gets on top of the game's configured heap/limit. */
export function containerMemoryMB(heapMB: number, type?: ServerType) {
  if (type) return heapMB + metaFor(type).memoryOverheadMB(heapMB);
  return heapMB + Math.max(512, Math.round(heapMB * 0.25));
}

function readCgroupMemoryLimit(): number | undefined {
  for (const f of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const v = fs.readFileSync(f, "utf8").trim();
      const n = Number(v);
      if (Number.isFinite(n) && n > 0 && n < 2 ** 60) return Math.floor(n / 1024 / 1024);
    } catch {
      /* not available */
    }
  }
  return undefined;
}

export interface HostInfo {
  memoryMB: number;
  usedMemoryMB: number;
  memoryPercent: number;
  cpus: number;
  loadPercent: number;
}

/** Accurate Linux host memory usage (excludes reclaimable page cache via MemAvailable). */
function readLinuxMemUsage(): { totalMB: number; usedMB: number } | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    const text = fs.readFileSync("/proc/meminfo", "utf8");
    const totalKB = Number(text.match(/^MemTotal:\s+(\d+)/m)?.[1]);
    const availKB = Number(text.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
    if (Number.isFinite(totalKB) && totalKB > 0 && Number.isFinite(availKB)) {
      const totalMB = Math.floor(totalKB / 1024);
      const usedMB = Math.max(0, Math.round((totalKB - availKB) / 1024));
      return { totalMB, usedMB };
    }
  } catch {
    /* not available */
  }
  return undefined;
}

export function hostInfo(dockerInfo?: { MemTotal?: number; NCPU?: number }): HostInfo {
  // Docker's view of the host is the most accurate when running in a container.
  const linux = readLinuxMemUsage();
  const memoryMB = dockerInfo?.MemTotal
    ? Math.floor(dockerInfo.MemTotal / 1024 / 1024)
    : linux?.totalMB ?? Math.min(Math.floor(os.totalmem() / 1024 / 1024), readCgroupMemoryLimit() ?? Infinity);
  const usedMemoryMB = linux
    ? Math.min(memoryMB, linux.usedMB)
    : Math.max(0, Math.round((os.totalmem() - os.freemem()) / 1024 / 1024));
  const memoryPercent = memoryMB > 0 ? Math.min(100, Math.round((usedMemoryMB / memoryMB) * 100)) : 0;
  const cpus = dockerInfo?.NCPU ?? os.availableParallelism();
  const load1 = os.loadavg()[0] ?? 0;
  const loadPercent = cpus > 0 ? Math.min(100, Math.round((load1 / cpus) * 100)) : 0;
  return { memoryMB, usedMemoryMB, memoryPercent, cpus, loadPercent };
}

/** Suggested global limit on first run: leave a quarter of the machine for ZimaOS and other apps. */
export function defaultLimits(host: HostInfo) {
  return {
    memoryMB: Math.max(1024, Math.floor((host.memoryMB * 0.75) / 256) * 256),
    cpus: Math.max(1, Math.floor(host.cpus * 0.75 * 2) / 2),
  };
}

export function reserved(servers: ServerConfig[]) {
  return servers.reduce(
    (acc, s) => ({ memoryMB: acc.memoryMB + containerMemoryMB(s.memoryMB, s.type), cpus: acc.cpus + s.cpus }),
    { memoryMB: 0, cpus: 0 },
  );
}

/**
 * The global limit is a budget, not a reservation: servers rarely all use their
 * full share at the same time, so the limits of the running servers may add up to
 * more than the budget. Only a single server may not ask for more than the whole
 * budget, which is checked when it is created or edited (see assertServerLimits).
 */

/**
 * CPU caps for running servers. Each keeps its own limit, but never more than
 * the global CPU limit. Docker applies this live.
 */
export function effectiveCpus(running: Pick<ServerConfig, "id" | "cpus">[], globalCpus: number) {
  return new Map(running.map((s) => [s.id, globalCpus > 0 ? Math.min(s.cpus, globalCpus) : s.cpus]));
}

/** Validate a single server's own limits against the global cap and sane bounds. */
export function assertServerLimits(settings: Settings, memoryMB: number, cpus: number, type?: ServerType) {
  const minMem = type ? metaFor(type).minMemoryMB : 512;
  if (!Number.isFinite(memoryMB) || memoryMB < minMem) throw new HttpError(400, "memory_too_low");
  if (!Number.isFinite(cpus) || cpus < 0.25) throw new HttpError(400, "cpu_too_low");
  const lim = settings.limits;
  const need = containerMemoryMB(memoryMB, type);
  if (lim.memoryMB > 0 && need > lim.memoryMB) {
    throw new HttpError(400, "limit_memory", { need, free: lim.memoryMB });
  }
  if (lim.cpus > 0 && cpus > lim.cpus) throw new HttpError(400, "limit_cpu", { need: cpus, free: lim.cpus });
}
