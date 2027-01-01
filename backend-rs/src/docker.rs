use std::{
    collections::{HashMap, HashSet},
    sync::RwLock,
    time::{Duration, Instant},
};
use bollard::{
    Docker,
    container::{
        Config as ContainerConfig, CreateContainerOptions, KillContainerOptions, LogOutput,
        LogsOptions, RemoveContainerOptions, StartContainerOptions, StatsOptions,
        StopContainerOptions, UpdateContainerOptions,
    },
    exec::{CreateExecOptions, StartExecResults},
    image::CreateImageOptions,
    models::{HostConfig, HostConfigLogConfig, PortBinding, RestartPolicy, RestartPolicyNameEnum},
};
use futures_util::StreamExt;
use serde::Serialize;

use crate::{
    config::{CONTAINER_PREFIX, Config},
    error::{ApiError, ApiResult},
    games::{docker_spec, plain_text, prepare_server_dir},
    resources::container_memory_mb,
    store::ServerConfig,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStats {
    pub cpu_percent: f64,
    #[serde(rename = "memoryMB")]
    pub memory_mb: u64,
    #[serde(rename = "memoryLimitMB")]
    pub memory_limit_mb: u64,
}

#[derive(Debug, Clone)]
pub struct DockerInfo {
    pub mem_total: Option<u64>,
    pub ncpu: Option<usize>,
}

pub fn container_name(id: &str) -> String {
    format!("{CONTAINER_PREFIX}srv-{id}")
}

pub fn playit_container_name() -> String {
    format!("{CONTAINER_PREFIX}playit")
}

pub struct DockerRuntime {
    pub docker: Option<Docker>,
    cfg: Config,
    pub pulling: RwLock<HashMap<String, u8>>,
    pub stage: RwLock<HashMap<String, String>>,
    pub stopping: RwLock<HashSet<String>>,
    prev_cpu: RwLock<HashMap<String, (u64, u64)>>,
    info_cache: RwLock<Option<(Instant, Option<DockerInfo>)>>,
}

impl DockerRuntime {
    pub fn new(cfg: Config) -> Self {
        let docker = Docker::connect_with_local_defaults().ok();
        Self {
            docker,
            cfg,
            pulling: RwLock::new(HashMap::new()),
            stage: RwLock::new(HashMap::new()),
            stopping: RwLock::new(HashSet::new()),
            prev_cpu: RwLock::new(HashMap::new()),
            info_cache: RwLock::new(None),
        }
    }

    fn client(&self) -> ApiResult<&Docker> {
        self.docker
            .as_ref()
            .ok_or_else(|| ApiError::new(axum::http::StatusCode::SERVICE_UNAVAILABLE, "docker_unavailable"))
    }

    pub async fn info_cached(&self) -> Option<DockerInfo> {
        if let Some((at, info)) = self.info_cache.read().unwrap().as_ref() {
            if at.elapsed() < Duration::from_secs(60) {
                return info.clone();
            }
        }
        let info = match &self.docker {
            Some(d) => match d.info().await {
                Ok(i) => Some(DockerInfo {
                    mem_total: i.mem_total.map(|v| v as u64),
                    ncpu: i.ncpu.map(|v| v as usize),
                }),
                Err(_) => None,
            },
            None => None,
        };
        *self.info_cache.write().unwrap() = Some((Instant::now(), info.clone()));
        info
    }

    pub async fn has_image(&self, image: &str) -> bool {
        let Ok(d) = self.client() else { return false };
        d.inspect_image(image).await.is_ok()
    }

    pub async fn pull_image(&self, id: &str, image: &str) -> ApiResult<()> {
        let d = self.client()?;
        self.stage.write().unwrap().insert(id.to_string(), "pulling".into());
        self.pulling.write().unwrap().insert(id.to_string(), 0);

        let mut layers: HashMap<String, (u64, u64, bool)> = HashMap::new();
        let opts = CreateImageOptions {
            from_image: image,
            ..Default::default()
        };
        let mut stream = d.create_image(Some(opts), None, None);
        let mut result = Ok(());
        while let Some(item) = stream.next().await {
            match item {
                Ok(ev) => {
                    if let (Some(lid), Some(status)) = (ev.id, ev.status) {
                        let prev = layers.get(&lid).copied().unwrap_or((0, 0, false));
                        if status.contains("Downloading") || status.contains("Extracting") || status.contains("Pulling fs layer") || status.contains("Waiting") {
                            let total = ev.progress_detail.as_ref().and_then(|p| p.total).map(|v| v as u64).unwrap_or(prev.1);
                            let cur = ev.progress_detail.as_ref().and_then(|p| p.current).map(|v| v as u64).unwrap_or(prev.0);
                            layers.insert(lid, (cur.min(if total > 0 { total } else { cur }), total, prev.2));
                        } else if status.contains("Pull complete") || status.contains("Already exists") {
                            let t = prev.1.max(1);
                            layers.insert(lid, (t, t, true));
                        }
                        if !layers.is_empty() {
                            let mut sum = 0.0f64;
                            for &(cur, tot, done) in layers.values() {
                                if done {
                                    sum += 1.0;
                                } else if tot > 0 {
                                    sum += (cur as f64 / tot as f64).min(0.98);
                                }
                            }
                            let pct = ((sum / layers.len() as f64) * 100.0).round().min(99.0) as u8;
                            self.pulling.write().unwrap().insert(id.to_string(), pct);
                        }
                    }
                }
                Err(e) => {
                    result = Err(ApiError::bad_gateway("download_failed").with_param("message", e.to_string()));
                    break;
                }
            }
        }
        self.pulling.write().unwrap().remove(id);
        result
    }

    pub async fn status(&self, id: &str) -> String {
        if self.pulling.read().unwrap().contains_key(id) {
            return "downloading".into();
        }
        if let Some(stg) = self.stage.read().unwrap().get(id) {
            if stg == "stopping" {
                return "stopping".into();
            }
            return "starting".into();
        }
        let Ok(d) = self.client() else { return "offline".into() };
        let Ok(info) = d.inspect_container(&container_name(id), None).await else {
            return "offline".into();
        };
        let Some(st) = info.state else { return "offline".into() };
        if st.running == Some(true) {
            if self.stopping.read().unwrap().contains(id) {
                return "stopping".into();
            }
            if let Some(h) = st.health {
                if let Some(hs) = h.status {
                    match hs {
                        bollard::models::HealthStatusEnum::STARTING => return "starting".into(),
                        bollard::models::HealthStatusEnum::UNHEALTHY => return "crashed".into(),
                        _ => {}
                    }
                }
            }
            return "online".into();
        }
        if let Some(code) = st.exit_code {
            if code != 0 && code != 143 && !self.stopping.read().unwrap().contains(id) {
                return "crashed".into();
            }
        }
        "offline".into()
    }

    pub async fn is_running(&self, id: &str) -> bool {
        let Ok(d) = self.client() else { return false };
        d.inspect_container(&container_name(id), None)
            .await
            .ok()
            .and_then(|i| i.state)
            .and_then(|s| s.running)
            .unwrap_or(false)
    }

    pub async fn start(&self, s: &ServerConfig, pull_latest: bool) -> ApiResult<()> {
        let d = self.client()?;
        let spec = docker_spec(s, &self.cfg);
        self.stage.write().unwrap().insert(s.id.clone(), "preparing".into());

        let res = async {
            prepare_server_dir(s, &self.cfg)?;
            let local = self.has_image(&spec.image).await;
            if !local || pull_latest {
                if let Err(e) = self.pull_image(&s.id, &spec.image).await {
                    if !local {
                        return Err(e);
                    }
                }
            }
            self.stage.write().unwrap().insert(s.id.clone(), "creating".into());
            let _ = self.remove(&s.id).await;

            let mem_bytes = (container_memory_mb(s.memory_mb, s.server_type) * 1024 * 1024) as i64;
            let mut exposed = HashMap::new();
            for p in &spec.exposed_ports {
                exposed.insert(p.clone(), HashMap::new());
            }
            let mut bindings = HashMap::new();
            for (k, vs) in &spec.port_bindings {
                bindings.insert(
                    k.clone(),
                    Some(
                        vs.iter()
                            .map(|hp| PortBinding {
                                host_ip: None,
                                host_port: Some(hp.clone()),
                            })
                            .collect(),
                    ),
                );
            }
            let mut log_cfg = HashMap::new();
            log_cfg.insert("max-size".to_string(), "10m".to_string());
            log_cfg.insert("max-file".to_string(), "3".to_string());

            let mut labels = HashMap::new();
            labels.insert("zimamc.server".to_string(), s.id.clone());
            labels.insert("zimamc.name".to_string(), s.name.clone());
            labels.insert("zimamc.type".to_string(), s.server_type.as_str().to_string());

            let cfg = ContainerConfig {
                image: Some(spec.image.clone()),
                user: spec.user.clone(),
                env: Some(spec.env),
                labels: Some(labels),
                exposed_ports: Some(exposed),
                tty: Some(false),
                open_stdin: Some(true),
                host_config: Some(HostConfig {
                    binds: Some(spec.binds),
                    port_bindings: Some(bindings),
                    cap_add: if spec.cap_add.is_empty() { None } else { Some(spec.cap_add) },
                    memory: Some(mem_bytes),
                    memory_swap: Some(mem_bytes),
                    nano_cpus: Some((s.cpus * 1e9).round() as i64),
                    cpu_shares: Some(512),
                    oom_score_adj: Some(300),
                    restart_policy: Some(RestartPolicy {
                        name: Some(RestartPolicyNameEnum::ON_FAILURE),
                        maximum_retry_count: Some(3),
                    }),
                    log_config: Some(HostConfigLogConfig {
                        typ: Some("json-file".to_string()),
                        config: Some(log_cfg),
                    }),
                    ..Default::default()
                }),
                ..Default::default()
            };

            let name = container_name(&s.id);
            d.create_container(
                Some(CreateContainerOptions {
                    name: name.as_str(),
                    platform: None,
                }),
                cfg,
            )
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?;

            self.stage.write().unwrap().insert(s.id.clone(), "starting".into());
            d.start_container(&name, None::<StartContainerOptions<String>>)
                .await
                .map_err(|e| ApiError::internal(e.to_string()))?;
            Ok(())
        }
        .await;

        self.stage.write().unwrap().remove(&s.id);
        res
    }

    pub async fn stop(&self, id: &str) -> ApiResult<()> {
        let d = self.client()?;
        self.stopping.write().unwrap().insert(id.to_string());
        self.stage.write().unwrap().insert(id.to_string(), "stopping".into());
        let res = d
            .stop_container(&container_name(id), Some(StopContainerOptions { t: 90 }))
            .await;
        self.stopping.write().unwrap().remove(id);
        self.stage.write().unwrap().remove(id);
        match res {
            Ok(_) => Ok(()),
            Err(bollard::errors::Error::DockerResponseServerError { status_code: 304 | 404, .. }) => Ok(()),
            Err(e) => Err(ApiError::internal(e.to_string())),
        }
    }

    pub async fn kill(&self, id: &str) -> ApiResult<()> {
        if let Ok(d) = self.client() {
            let _ = d
                .kill_container(&container_name(id), None::<KillContainerOptions<String>>)
                .await;
        }
        Ok(())
    }

    pub async fn remove(&self, id: &str) -> ApiResult<()> {
        if let Ok(d) = self.client() {
            let _ = d
                .remove_container(
                    &container_name(id),
                    Some(RemoveContainerOptions {
                        force: true,
                        ..Default::default()
                    }),
                )
                .await;
        }
        Ok(())
    }

    pub async fn set_cpus(&self, id: &str, cpus: f64) {
        if let Ok(d) = self.client() {
            if self.is_running(id).await {
                let _ = d
                    .update_container(
                        &container_name(id),
                        UpdateContainerOptions::<String> {
                            nano_cpus: Some((cpus * 1e9).round() as i64),
                            ..Default::default()
                        },
                    )
                    .await;
            }
        }
    }

    pub async fn stats(&self, id: &str) -> Option<ServerStats> {
        let d = self.client().ok()?;
        let mut stream = d.stats(
            &container_name(id),
            Some(StatsOptions {
                stream: false,
                one_shot: true,
            }),
        );
        let st = stream.next().await?.ok()?;
        let cur_cpu = st.cpu_stats.cpu_usage.total_usage;
        let cur_sys = st.cpu_stats.system_cpu_usage.unwrap_or(0);
        // `one_shot: true` is instant (~2ms) but omits `precpu_stats`, so we compute
        // the exact delta against the previous 4s sample ourselves.
        let prev = {
            let mut map = self.prev_cpu.write().unwrap();
            map.insert(id.to_string(), (cur_cpu, cur_sys))
        };
        let (pre_cpu, pre_sys) = prev.unwrap_or((
            st.precpu_stats.cpu_usage.total_usage,
            st.precpu_stats.system_cpu_usage.unwrap_or(0),
        ));
        let cpu_delta = cur_cpu.saturating_sub(pre_cpu) as f64;
        let sys_delta = cur_sys.saturating_sub(pre_sys) as f64;
        let ncpu = st.cpu_stats.online_cpus.unwrap_or(1) as f64;
        let cpu_percent = if sys_delta > 0.0 && pre_sys > 0 {
            ((cpu_delta / sys_delta) * ncpu * 100.0 * 10.0).round() / 10.0
        } else {
            0.0
        };
        let cache = st
            .memory_stats
            .stats
            .as_ref()
            .map(|ms| match ms {
                bollard::container::MemoryStatsStats::V2(v2) => v2.inactive_file,
                bollard::container::MemoryStatsStats::V1(v1) => v1.cache,
            })
            .unwrap_or(0);
        let used = st.memory_stats.usage.unwrap_or(0).saturating_sub(cache);
        let limit = st.memory_stats.limit.unwrap_or(0);
        Some(ServerStats {
            cpu_percent,
            memory_mb: (used as f64 / 1024.0 / 1024.0).round() as u64,
            memory_limit_mb: (limit as f64 / 1024.0 / 1024.0).round() as u64,
        })
    }

    pub async fn rcon(&self, id: &str, command: &str) -> ApiResult<String> {
        let d = self.client()?;
        let exec = d
            .create_exec(
                &container_name(id),
                CreateExecOptions {
                    cmd: Some(vec!["rcon-cli", command]),
                    attach_stdout: Some(true),
                    attach_stderr: Some(true),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?;

        let mut out = String::new();
        if let StartExecResults::Attached { mut output, .. } = d
            .start_exec(&exec.id, None)
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?
        {
            while let Some(Ok(chunk)) = output.next().await {
                match chunk {
                    LogOutput::StdOut { message } | LogOutput::StdErr { message } => {
                        out.push_str(&String::from_utf8_lossy(&message));
                    }
                    _ => {}
                }
            }
        }
        Ok(plain_text(&out))
    }

    pub fn logs_stream(
        &self,
        id: &str,
        tail: usize,
    ) -> ApiResult<impl futures_util::Stream<Item = Result<LogOutput, bollard::errors::Error>> + '_> {
        let d = self.client()?;
        Ok(d.logs(
            &container_name(id),
            Some(LogsOptions {
                follow: true,
                stdout: true,
                stderr: true,
                tail: tail.to_string(),
                ..Default::default()
            }),
        ))
    }

    pub async fn recent_logs(&self, id: &str, tail: usize) -> String {
        let Ok(d) = self.client() else { return String::new() };
        let mut stream = d.logs(
            &container_name(id),
            Some(LogsOptions {
                follow: false,
                stdout: true,
                stderr: true,
                tail: tail.to_string(),
                ..Default::default()
            }),
        );
        let mut out = String::new();
        while let Some(Ok(chunk)) = stream.next().await {
            match chunk {
                LogOutput::StdOut { message } | LogOutput::StdErr { message } => {
                    out.push_str(&String::from_utf8_lossy(&message));
                }
                _ => {}
            }
        }
        out
    }

    pub async fn exit_code(&self, id: &str) -> Option<i64> {
        let d = self.client().ok()?;
        d.inspect_container(&container_name(id), None)
            .await
            .ok()?
            .state?
            .exit_code
    }

    pub async fn agent_running(&self) -> bool {
        let Ok(d) = self.client() else { return false };
        d.inspect_container(&playit_container_name(), None)
            .await
            .ok()
            .and_then(|i| i.state)
            .and_then(|s| s.running)
            .unwrap_or(false)
    }

    pub async fn start_playit(&self, secret_key: &str) -> ApiResult<()> {
        let d = self.client()?;
        let name = playit_container_name();
        let _ = d
            .remove_container(
                &name,
                Some(RemoveContainerOptions {
                    force: true,
                    ..Default::default()
                }),
            )
            .await;
        if !self.has_image(&self.cfg.playit_image).await {
            let _ = self.pull_image("playit", &self.cfg.playit_image).await;
        }
        let cfg = ContainerConfig {
            image: Some(self.cfg.playit_image.clone()),
            env: Some(vec![format!("SECRET_KEY={secret_key}")]),
            host_config: Some(HostConfig {
                network_mode: Some("host".into()),
                restart_policy: Some(RestartPolicy {
                    name: Some(RestartPolicyNameEnum::UNLESS_STOPPED),
                    maximum_retry_count: None,
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        d.create_container(
            Some(CreateContainerOptions {
                name: name.as_str(),
                platform: None,
            }),
            cfg,
        )
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
        d.start_container(&name, None::<StartContainerOptions<String>>)
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?;
        Ok(())
    }

    pub async fn stop_playit(&self) {
        if let Ok(d) = self.client() {
            let _ = d
                .remove_container(
                    &playit_container_name(),
                    Some(RemoveContainerOptions {
                        force: true,
                        ..Default::default()
                    }),
                )
                .await;
        }
    }
}
