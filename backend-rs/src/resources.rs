#[cfg(target_os = "linux")]
use std::fs;
use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use crate::{
    error::{ApiError, ApiResult},
    games::meta_for,
    store::{Limits, ServerConfig, ServerType, Settings},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    #[serde(rename = "memoryMB")]
    pub memory_mb: u64,
    #[serde(rename = "usedMemoryMB")]
    pub used_memory_mb: u64,
    pub memory_percent: u64,
    pub cpus: usize,
    pub load_percent: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReservedResources {
    #[serde(rename = "memoryMB")]
    pub memory_mb: u64,
    pub cpus: f64,
}

pub fn container_memory_mb(heap_mb: u64, server_type: ServerType) -> u64 {
    heap_mb + meta_for(server_type).memory_overhead_mb(heap_mb)
}

#[cfg(target_os = "linux")]
fn read_linux_mem_usage() -> Option<(u64, u64)> {
    let text = fs::read_to_string("/proc/meminfo").ok()?;
    let mut total_kb = None;
    let mut avail_kb = None;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok());
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok());
        }
    }
    let total = total_kb?;
    let avail = avail_kb?;
    let total_mb = total / 1024;
    let used_mb = total.saturating_sub(avail) / 1024;
    Some((total_mb, used_mb))
}

#[cfg(not(target_os = "linux"))]
fn read_linux_mem_usage() -> Option<(u64, u64)> {
    None
}

pub fn host_info(docker_mem_total: Option<u64>, docker_cpus: Option<usize>) -> HostInfo {
    let mut sys = System::new();
    sys.refresh_memory();
    let linux = read_linux_mem_usage();
    let memory_mb = docker_mem_total
        .map(|b| b / 1024 / 1024)
        .or_else(|| linux.map(|(t, _)| t))
        .unwrap_or_else(|| sys.total_memory() / 1024 / 1024);
    let used_memory_mb = linux
        .map(|(_, u)| u.min(memory_mb))
        .unwrap_or_else(|| (sys.used_memory() / 1024 / 1024).min(memory_mb));
    let memory_percent = if memory_mb > 0 {
        ((used_memory_mb * 100) / memory_mb).min(100)
    } else {
        0
    };
    let cpus = docker_cpus.unwrap_or_else(|| {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
    });
    let load1 = System::load_average().one;
    let load_percent = if cpus > 0 {
        ((load1 / cpus as f64) * 100.0).round().clamp(0.0, 100.0) as u64
    } else {
        0
    };
    HostInfo {
        memory_mb,
        used_memory_mb,
        memory_percent,
        cpus,
        load_percent,
    }
}

pub fn zimamc_memory_mb() -> u64 {
    let mut sys = System::new();
    let pid = Pid::from_u32(std::process::id());
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        false,
        ProcessRefreshKind::nothing().with_memory(),
    );
    sys.process(pid)
        .map(|p| (p.memory() as f64 / 1024.0 / 1024.0).round() as u64)
        .unwrap_or(0)
}

pub fn default_limits(host: &HostInfo) -> Limits {
    let mem = (((host.memory_mb as f64 * 0.75) / 256.0).floor() as u64 * 256).max(1024);
    let cpus = ((host.cpus as f64 * 0.75 * 2.0).floor() / 2.0).max(1.0);
    Limits { memory_mb: mem, cpus }
}

pub fn reserved(servers: &[ServerConfig]) -> ReservedResources {
    let mut memory_mb = 0u64;
    let mut cpus = 0.0f64;
    for s in servers {
        memory_mb += container_memory_mb(s.memory_mb, s.server_type);
        cpus += s.cpus;
    }
    ReservedResources { memory_mb, cpus }
}

pub fn assert_server_limits(settings: &Settings, memory_mb: u64, cpus: f64, server_type: ServerType) -> ApiResult<()> {
    let min_mem = meta_for(server_type).min_memory_mb;
    if memory_mb < min_mem {
        return Err(ApiError::bad_request("memory_too_low"));
    }
    if !cpus.is_finite() || cpus < 0.25 {
        return Err(ApiError::bad_request("cpu_too_low"));
    }
    let lim = &settings.limits;
    let need = container_memory_mb(memory_mb, server_type);
    if lim.memory_mb > 0 && need > lim.memory_mb {
        return Err(ApiError::bad_request("limit_memory")
            .with_param("need", need)
            .with_param("free", lim.memory_mb));
    }
    if lim.cpus > 0.0 && cpus > lim.cpus {
        return Err(ApiError::bad_request("limit_cpu")
            .with_param("need", cpus)
            .with_param("free", lim.cpus));
    }
    Ok(())
}
