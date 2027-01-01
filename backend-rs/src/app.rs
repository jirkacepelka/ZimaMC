use std::{
    collections::HashMap,
    fs,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};
use axum::{
    Json, Router,
    body::Body,
    extract::{
        ConnectInfo, DefaultBodyLimit, Multipart, Path as AxumPath, Query, State, WebSocketUpgrade,
        ws::Message,
    },
    http::{HeaderMap, HeaderValue, Request, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use bollard::container::LogOutput;
use chrono::Utc;
use futures_util::StreamExt;
use rand::RngCore;
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

use crate::{
    addons::{Addons, addon_spec},
    auth::Auth,
    backups::Backups,
    config::{Config, VERSION},
    crash::{CrashProblem, analyze_crash},
    docker::{DockerRuntime, ServerStats},
    error::{ApiError, ApiResult},
    files::{
        chown_for_server, dir_size, extract_tar_gz_smart, extract_zip_smart, list_dir, mkdir,
        pack_dir_tar_gz, read_text, remove, rename, safe_join, write_text,
    },
    games::{
        content_kind, default_game_options, game_of, meta_for, parse_player_list,
    },
    modrinth::Modrinth,
    network::{Network, cloudflare_token_url, fqdn, is_cgnat, is_valid_subdomain, lan_ip},
    resources::{
        assert_server_limits, container_memory_mb, default_limits, host_info, reserved,
        zimamc_memory_mb,
    },
    sleep::SleepManager,
    storage::{browse, list_locations, prepare_base, space_of},
    store::{
        AdvancedConfig, AutoRestartConfig, AutoSleepConfig, BackupConfig, ExtraPort, Properties,
        ServerConfig, ServerType, Store,
    },
    versions::VersionCache,
};

#[derive(Debug, Clone)]
pub struct LiveState {
    pub status: String,
    pub stats: Option<ServerStats>,
    pub players_online: u32,
    pub players_max: u32,
    pub player_names: Vec<String>,
}

impl Default for LiveState {
    fn default() -> Self {
        Self {
            status: "offline".into(),
            stats: None,
            players_online: 0,
            players_max: 20,
            player_names: vec![],
        }
    }
}

pub struct AppState {
    pub cfg: Config,
    pub store: Arc<Store>,
    pub auth: Arc<Auth>,
    pub docker: Arc<DockerRuntime>,
    pub versions: Arc<VersionCache>,
    pub modrinth: Arc<Modrinth>,
    pub addons: Arc<Addons>,
    pub backups: Arc<Backups>,
    pub network: Arc<Network>,
    pub http: Client,
    pub live: RwLock<HashMap<String, LiveState>>,
    pub problems: RwLock<HashMap<String, CrashProblem>>,
    pub last_active: RwLock<HashMap<String, Instant>>,
    pub sleep: Arc<SleepManager>,
    pub disk_cache: RwLock<Option<(Instant, u64)>>,
    pub disk_scanning: RwLock<bool>,
    pub static_cache: HashMap<String, StaticAsset>,
}

#[derive(Clone)]
pub struct StaticAsset {
    pub mime: HeaderValue,
    pub raw: bytes::Bytes,
    pub gzip: Option<bytes::Bytes>,
    pub immutable: bool,
}

fn load_static_cache(root: &std::path::Path) -> HashMap<String, StaticAsset> {
    let mut map = HashMap::new();
    fn walk(base: &std::path::Path, dir: &std::path::Path, map: &mut HashMap<String, StaticAsset>) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                walk(base, &p, map);
            } else if p.is_file() {
                let Ok(rel) = p.strip_prefix(base) else { continue };
                let key = rel.to_string_lossy().replace('\\', "/");
                let Ok(data) = fs::read(&p) else { continue };
                let mime_str = mime_guess::from_path(&p).first_or_octet_stream();
                let mime = HeaderValue::from_str(mime_str.as_ref())
                    .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
                let compressible = mime_str.type_() == "text"
                    || matches!(mime_str.subtype().as_str(), "javascript" | "json" | "svg" | "xml");
                let gzip = if compressible && data.len() > 512 {
                    use flate2::{Compression, write::GzEncoder};
                    use std::io::Write;
                    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
                    if enc.write_all(&data).is_ok() {
                        enc.finish().ok().map(bytes::Bytes::from)
                    } else {
                        None
                    }
                } else {
                    None
                };
                let immutable = key.starts_with("assets/");
                map.insert(
                    key,
                    StaticAsset {
                        mime,
                        raw: bytes::Bytes::from(data),
                        gzip,
                        immutable,
                    },
                );
            }
        }
    }
    if root.exists() {
        walk(root, root, &mut map);
    }
    map
}

impl AppState {
    pub fn new(cfg: Config) -> Arc<Self> {
        let _ = fs::create_dir_all(&cfg.data_dir);
        let _ = fs::create_dir_all(&cfg.servers_dir);
        let _ = fs::create_dir_all(&cfg.backups_dir);

        let store = Arc::new(Store::load(cfg.store_file.clone()));
        let auth = Arc::new(Auth::new(store.clone(), cfg.sessions_file.clone()));
        let http = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .expect("http client");
        let docker = Arc::new(DockerRuntime::new(cfg.clone()));
        let versions = Arc::new(VersionCache::new(http.clone()));
        let modrinth = Arc::new(Modrinth::new(http.clone(), cfg.clone()));
        let addons = Arc::new(Addons::new(http.clone(), cfg.clone()));
        let backups = Arc::new(Backups::new(cfg.clone(), store.clone()));
        let network = Arc::new(Network::new(http.clone()));

        let static_cache = load_static_cache(&cfg.static_dir);

        Arc::new(Self {
            cfg,
            store,
            auth,
            docker,
            versions,
            modrinth,
            addons,
            backups,
            network,
            http,
            live: RwLock::new(HashMap::new()),
            problems: RwLock::new(HashMap::new()),
            last_active: RwLock::new(HashMap::new()),
            sleep: Arc::new(SleepManager::new()),
            disk_cache: RwLock::new(None),
            disk_scanning: RwLock::new(false),
            static_cache,
        })
    }

    pub fn disk_bytes_nonblocking(self: &Arc<Self>) -> u64 {
        let cached = *self.disk_cache.read().unwrap();
        let stale = cached.map(|(at, _)| at.elapsed() > Duration::from_secs(120)).unwrap_or(true);
        if stale {
            let mut scanning = self.disk_scanning.write().unwrap();
            if !*scanning {
                *scanning = true;
                let st = self.clone();
                tokio::task::spawn_blocking(move || {
                    let bytes = dir_size(&st.cfg.data_dir);
                    *st.disk_cache.write().unwrap() = Some((Instant::now(), bytes));
                    *st.disk_scanning.write().unwrap() = false;
                });
            }
        }
        cached.map(|(_, b)| b).unwrap_or(0)
    }

    pub async fn refresh_live(&self) {
        let servers = self.store.read().servers;
        for s in servers {
            let status = if self.sleep.is_sleeping(&s.id) {
                "sleeping".into()
            } else {
                tokio::time::timeout(Duration::from_secs(5), self.docker.status(&s.id))
                    .await
                    .unwrap_or_else(|_| "offline".into())
            };
            let stats = if status == "online" || status == "starting" {
                tokio::time::timeout(Duration::from_secs(5), self.docker.stats(&s.id))
                    .await
                    .ok()
                    .flatten()
            } else {
                None
            };
            let (mut online, mut max, mut names) = (0, s.properties.max_players, vec![]);
            if status == "online" && meta_for(s.server_type).supports_players {
                if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(5), self.docker.rcon(&s.id, "list")).await {
                    if let Some((o, m, ns)) = parse_player_list(&out) {
                        online = o;
                        max = m;
                        names = ns;
                    }
                }
            }
            if status == "online" {
                self.problems.write().unwrap().remove(&s.id);
                let mut la = self.last_active.write().unwrap();
                if online > 0 || !la.contains_key(&s.id) {
                    la.insert(s.id.clone(), Instant::now());
                }
            } else if status == "crashed" {
                if !self.problems.read().unwrap().contains_key(&s.id) {
                    let logs = tokio::time::timeout(Duration::from_secs(4), self.docker.recent_logs(&s.id, 80))
                        .await
                        .unwrap_or_default();
                    let code = tokio::time::timeout(Duration::from_secs(3), self.docker.exit_code(&s.id))
                        .await
                        .ok()
                        .flatten();
                    if let Some(prob) = analyze_crash(&logs, code, s.port) {
                        self.problems.write().unwrap().insert(s.id.clone(), prob);
                    }
                }
            } else if status == "offline" || status == "sleeping" {
                self.last_active.write().unwrap().remove(&s.id);
            }
            self.live.write().unwrap().insert(
                s.id,
                LiveState {
                    status,
                    stats,
                    players_online: online,
                    players_max: max,
                    player_names: names,
                },
            );
        }
    }

    pub fn server_view(&self, s: &ServerConfig) -> Value {
        let live = self.live.read().unwrap().get(&s.id).cloned().unwrap_or_default();
        let stage = self.docker.stage.read().unwrap().get(&s.id).cloned();
        let dl = self.docker.pulling.read().unwrap().get(&s.id).copied();
        let meta = meta_for(s.server_type);
        let settings = self.store.read().settings;
        let lan = settings.network.lan_ip.or_else(lan_ip).map(|ip| format!("{ip}:{}", s.port));
        let public = settings.network.public_ip.map(|ip| format!("{ip}:{}", s.port));
        let domain = s.domain.as_ref().map(|d| format!("{}.{}", d.name, d.zone_name));
        let tunnel = s.tunnel.as_ref().and_then(|t| t.address.clone());

        let mut val = serde_json::to_value(s).unwrap();
        let obj = val.as_object_mut().unwrap();
        obj.insert("status".into(), json!(live.status));
        obj.insert("stage".into(), json!(stage));
        if let Some(p) = dl {
            obj.insert("downloadProgress".into(), json!(p));
        }
        let problem = self.problems.read().unwrap().get(&s.id).cloned();
        obj.insert("problem".into(), json!(problem));
        obj.insert("stats".into(), json!(live.stats));
        obj.insert(
            "players".into(),
            json!({ "online": live.players_online, "max": live.players_max, "names": live.player_names }),
        );
        obj.insert("containerMemoryMB".into(), json!(container_memory_mb(s.memory_mb, s.server_type)));
        obj.insert(
            "address".into(),
            json!({ "lan": lan, "public": public, "domain": domain, "tunnel": tunnel }),
        );
        obj.insert("services".into(), json!([]));
        obj.insert(
            "storagePath".into(),
            json!(s.storage.clone().unwrap_or_else(|| self.cfg.data_dir.to_string_lossy().to_string())),
        );
        obj.insert("move".into(), Value::Null);
        obj.insert("game".into(), json!(game_of(s.server_type)));
        obj.insert("protocol".into(), json!(meta.protocol));
        obj.insert("supportsNative".into(), json!(meta.supports_native));
        val
    }

    pub fn next_port(&self, t: ServerType) -> ApiResult<u16> {
        let meta = meta_for(t);
        let used: std::collections::HashSet<u16> = self
            .store
            .read()
            .servers
            .iter()
            .flat_map(|s| {
                let sp = meta_for(s.server_type).port_span;
                s.port..s.port.saturating_add(sp)
            })
            .collect();
        let step = meta.port_span.max(1);
        let mut p = meta.default_port;
        while p < meta.default_port.saturating_add(200) {
            if (0..meta.port_span).all(|i| !used.contains(&(p + i))) {
                return Ok(p);
            }
            p = p.saturating_add(step);
        }
        Err(ApiError::conflict("no_free_port"))
    }
}

pub fn build_router(state: Arc<AppState>) -> Router {
    let api = Router::new()
        // Public auth
        .route("/status", get(get_status))
        .route("/setup", post(post_setup))
        .route("/login", post(post_login))
        .route("/logout", post(post_logout))
        .route("/password", post(post_password))
        // System & settings
        .route("/system", get(get_system))
        .route("/settings", put(put_settings))
        .route("/versions/{type}", get(get_versions))
        // Servers
        .route("/servers", get(list_servers).post(create_server))
        .route("/servers/{id}", get(get_server).patch(patch_server).delete(delete_server))
        .route("/servers/{id}/import", post(import_server).layer(DefaultBodyLimit::max(4 * 1024 * 1024 * 1024)))
        .route("/servers/{id}/start", post(start_server))
        .route("/servers/{id}/stop", post(stop_server))
        .route("/servers/{id}/restart", post(restart_server))
        .route("/servers/{id}/update-image", post(update_image))
        .route("/servers/{id}/crossplay", post(enable_crossplay).delete(disable_crossplay))
        .route("/servers/{id}/kill", post(kill_server))
        .route("/servers/{id}/command", post(send_command))
        .route("/servers/{id}/console", get(ws_console))
        .route("/servers/{id}/pregen", get(get_pregen))
        .route("/servers/{id}/content", get(get_content))
        .route("/servers/{id}/commands", get(get_commands))
        // Modrinth & Java MC plugins/mods
        .route("/servers/{id}/projects", get(get_projects).post(install_project))
        .route("/servers/{id}/projects/search", get(search_projects))
        .route("/servers/{id}/projects/categories", get(project_categories))
        .route("/servers/{id}/projects/{pid}/details", get(project_details))
        .route("/servers/{id}/projects/{pid}", delete(uninstall_project))
        .route("/servers/{id}/projects-manual", delete(delete_manual_project))
        .route("/servers/{id}/projects/updates", get(project_updates))
        .route("/servers/{id}/projects/update-all", post(update_all_projects))
        .route("/servers/{id}/projects/url", post(install_project_url))
        .route("/servers/{id}/projects/upload", post(upload_project_jars).layer(DefaultBodyLimit::max(512 * 1024 * 1024)))
        // Unified game addons (Pumpkin, Valheim, Terraria, Factorio)
        .route("/servers/{id}/addons", get(get_addons).delete(delete_addon))
        .route("/servers/{id}/addons/search", get(search_addons))
        .route("/servers/{id}/addons/install", post(install_addon))
        .route("/servers/{id}/addons/upload", post(upload_addons).layer(DefaultBodyLimit::max(512 * 1024 * 1024)))
        // Backwards-compatible Pumpkin endpoints
        .route("/servers/{id}/pumpkin-plugins", get(get_pumpkin_plugins).delete(delete_addon))
        .route("/servers/{id}/pumpkin-plugins/url", post(install_addon))
        .route("/servers/{id}/pumpkin-plugins/upload", post(upload_addons).layer(DefaultBodyLimit::max(256 * 1024 * 1024)))
        // Players
        .route("/servers/{id}/players", get(get_players).post(post_player))
        .route("/servers/{id}/players/kick", post(kick_player))
        // Files
        .route("/servers/{id}/files", get(list_files).delete(delete_file))
        .route("/servers/{id}/files/content", get(read_file_content).put(write_file_content))
        .route("/servers/{id}/files/mkdir", post(mkdir_file))
        .route("/servers/{id}/files/rename", post(rename_file))
        .route("/servers/{id}/files/upload", post(upload_files).layer(DefaultBodyLimit::max(4 * 1024 * 1024 * 1024)))
        .route("/servers/{id}/files/download", get(download_file))
        .route("/servers/{id}/files/download-all", get(download_all_files))
        // Backups
        .route("/servers/{id}/backups", get(list_backups).post(create_backup).delete(delete_backup))
        .route("/servers/{id}/backups/restore", post(restore_backup))
        .route("/servers/{id}/backups/download", get(download_backup))
        // Storage & Network
        .route("/storage", get(get_storage))
        .route("/storage/check", post(check_storage))
        .route("/storage/browse", get(browse_storage))
        .route("/network", get(get_network))
        .route("/network/cloudflare", post(connect_cloudflare).delete(disconnect_cloudflare))
        .route("/network/cloudflare/zones", get(cloudflare_zones))
        .route("/servers/{id}/domain", put(set_domain).delete(delete_domain))
        .route("/network/playit/claim", post(start_playit_claim).get(poll_playit_claim))
        .route("/network/playit", delete(disconnect_playit))
        .route("/servers/{id}/tunnel", post(enable_tunnel).delete(disable_tunnel))
        .route("/servers/{id}/network/open-port", post(open_server_port))
        .route("/servers/{id}/network/check", post(check_server_reachable))
        .route("/benchmark", post(post_benchmark))
        .route("/pregen/estimate", get(get_pregen_estimate))
        .layer(middleware::from_fn_with_state(state.clone(), auth_middleware));

    Router::new()
        .nest("/api", api)
        .fallback(serve_static)
        .with_state(state)
}

async fn auth_middleware(
    State(st): State<Arc<AppState>>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let path = req.uri().path();
    if matches!(path, "/api/status" | "/api/setup" | "/api/login" | "/status" | "/setup" | "/login") {
        return next.run(req).await;
    }
    if !st.auth.is_logged_in(req.headers()) {
        return ApiError::unauthorized("not_logged_in").into_response();
    }
    next.run(req).await
}

// ---- Static frontend served 100% from RAM with pre-compressed gzip & immutable cache ----

async fn serve_static(State(st): State<Arc<AppState>>, req: Request<Body>) -> Response {
    let uri_path = req.uri().path();
    if uri_path.starts_with("/api/") {
        return ApiError::not_found("not_found").into_response();
    }
    let rel = uri_path.trim_start_matches('/');
    let asset = if rel.is_empty() {
        st.static_cache.get("index.html")
    } else {
        st.static_cache.get(rel).or_else(|| st.static_cache.get("index.html"))
    };
    let Some(asset) = asset else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let accepts_gzip = req
        .headers()
        .get(header::ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.contains("gzip"))
        .unwrap_or(false);
    let cache = if asset.immutable {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    if accepts_gzip {
        if let Some(gz) = &asset.gzip {
            return (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, asset.mime.clone()),
                    (header::CONTENT_ENCODING, HeaderValue::from_static("gzip")),
                    (header::VARY, HeaderValue::from_static("Accept-Encoding")),
                    (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
                ],
                gz.clone(),
            )
                .into_response();
        }
    }
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, asset.mime.clone()),
            (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
        ],
        asset.raw.clone(),
    )
        .into_response()
}

// ---- Auth handlers ----

async fn get_status(State(st): State<Arc<AppState>>, headers: HeaderMap) -> Json<Value> {
    let s = st.store.read().settings;
    Json(json!({
        "version": VERSION,
        "setUp": st.auth.is_set_up(),
        "loggedIn": st.auth.is_logged_in(&headers),
        "language": s.language,
        "theme": s.theme.unwrap_or_else(|| "zimaos".into()),
        "colorScheme": s.color_scheme.unwrap_or_else(|| "system".into()),
    }))
}

#[derive(Deserialize)]
struct SetupBody {
    password: String,
    language: Option<String>,
    limits: Option<crate::store::Limits>,
}

async fn post_setup(State(st): State<Arc<AppState>>, Json(body): Json<SetupBody>) -> ApiResult<Response> {
    if st.auth.is_set_up() {
        return Err(ApiError::conflict("already_set_up"));
    }
    st.auth.set_password(&body.password)?;
    let info = st.docker.info_cached().await;
    let host = host_info(info.as_ref().and_then(|i| i.mem_total), info.as_ref().and_then(|i| i.ncpu));
    let lims = body.limits.unwrap_or_else(|| default_limits(&host));
    st.store.mutate(|d| {
        if let Some(lang) = body.language {
            d.settings.language = lang.chars().take(10).collect();
        }
        d.settings.limits = lims;
    });
    let cookie = st.auth.start_session();
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response())
}

#[derive(Deserialize)]
struct LoginBody {
    password: String,
}

async fn post_login(
    State(st): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<LoginBody>,
) -> ApiResult<Response> {
    let ip = addr.ip().to_string();
    st.auth.check_rate_limit(&ip)?;
    if !st.auth.verify(&body.password) {
        st.auth.record_failure(&ip);
        return Err(ApiError::unauthorized("wrong_password"));
    }
    let cookie = st.auth.start_session();
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response())
}

async fn post_logout(State(st): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let cookie = st.auth.end_session(&headers);
    ([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response()
}

#[derive(Deserialize)]
struct PasswordBody {
    current: String,
    next: String,
}

async fn post_password(State(st): State<Arc<AppState>>, Json(body): Json<PasswordBody>) -> ApiResult<Response> {
    if !st.auth.verify(&body.current) {
        return Err(ApiError::unauthorized("wrong_password"));
    }
    st.auth.set_password(&body.next)?;
    let cookie = st.auth.start_session();
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response())
}

// ---- System & Settings ----

async fn get_system(State(st): State<Arc<AppState>>) -> Json<Value> {
    let info = st.docker.info_cached().await;
    let host = host_info(info.as_ref().and_then(|i| i.mem_total), info.as_ref().and_then(|i| i.ncpu));
    let data = st.store.read();
    let live = st.live.read().unwrap();
    let running: Vec<ServerConfig> = data
        .servers
        .iter()
        .filter(|s| {
            matches!(
                live.get(&s.id).map(|l| l.status.as_str()),
                Some("online" | "starting" | "stopping")
            )
        })
        .cloned()
        .collect();
    let (used_mem, used_cpu) = live.values().fold((0u64, 0.0f64), |(m, c), l| {
        (
            m + l.stats.as_ref().map(|x| x.memory_mb).unwrap_or(0),
            c + l.stats.as_ref().map(|x| x.cpu_percent).unwrap_or(0.0),
        )
    });
    drop(live);

    let disk_bytes = st.disk_bytes_nonblocking();
    let s = &data.settings;
    Json(json!({
        "version": VERSION,
        "docker": info.is_some(),
        "runtime": "docker",
        "platform": if st.cfg.is_windows { "win32" } else { "linux" },
        "host": host,
        "zimamcMemoryMB": zimamc_memory_mb(),
        "suggestedLimits": default_limits(&host),
        "settings": {
            "language": s.language,
            "theme": s.theme,
            "colorScheme": s.color_scheme,
            "showAdvanced": s.show_advanced,
            "limits": s.limits,
            "network": s.network,
            "cloudflareConnected": s.cloudflare.is_some(),
            "playitConnected": s.playit.is_some(),
        },
        "usage": {
            "limits": s.limits,
            "reserved": reserved(&running),
            "used": { "memoryMB": used_mem, "cpuPercent": used_cpu },
            "diskBytes": disk_bytes,
        },
    }))
}

async fn put_settings(State(st): State<Arc<AppState>>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    st.store.mutate(|d| {
        let s = &mut d.settings;
        if let Some(lang) = b.get("language").and_then(|v| v.as_str()) {
            s.language = lang.chars().take(10).collect();
        }
        if let Some(theme) = b.get("theme").and_then(|v| v.as_str()) {
            if matches!(theme, "zimaos" | "minecraft" | "nordic" | "obsidian") {
                s.theme = Some(theme.into());
            }
        }
        if let Some(cs) = b.get("colorScheme").and_then(|v| v.as_str()) {
            if matches!(cs, "system" | "light" | "dark") {
                s.color_scheme = Some(cs.into());
            }
        }
        if let Some(adv) = b.get("showAdvanced").and_then(|v| v.as_bool()) {
            s.show_advanced = adv;
        }
        if let Some(lim) = b.get("limits").and_then(|v| v.as_object()) {
            if let Some(m) = lim.get("memoryMB").and_then(|v| v.as_u64()) {
                s.limits.memory_mb = m;
            }
            if let Some(c) = lim.get("cpus").and_then(|v| v.as_f64()) {
                s.limits.cpus = c.max(0.0);
            }
        }
        if let Some(net) = b.get("network").and_then(|v| v.as_object()) {
            if let Some(v) = net.get("lanIp").and_then(|v| v.as_str()) {
                s.network.lan_ip = if v.is_empty() { None } else { Some(v.into()) };
            }
            if let Some(v) = net.get("publicIp").and_then(|v| v.as_str()) {
                s.network.public_ip = if v.is_empty() { None } else { Some(v.into()) };
            }
            if let Some(v) = net.get("upnp").and_then(|v| v.as_bool()) {
                s.network.upnp = v;
            }
        }
    });
    Ok(Json(json!({ "ok": true })))
}

async fn get_versions(
    State(st): State<Arc<AppState>>,
    AxumPath(typ): AxumPath<String>,
) -> ApiResult<Json<Value>> {
    let t = ServerType::from_str_upper(&typ).ok_or_else(|| ApiError::bad_request("invalid_type"))?;
    let versions = st.versions.list(t).await?;
    Ok(Json(json!({ "versions": versions })))
}

// ---- Servers ----

async fn list_servers(State(st): State<Arc<AppState>>) -> Json<Value> {
    let servers: Vec<Value> = st.store.read().servers.iter().map(|s| st.server_view(s)).collect();
    Json(json!({ "servers": servers }))
}

async fn get_server(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    Ok(Json(json!({ "server": st.server_view(&s) })))
}

async fn create_server(State(st): State<Arc<AppState>>, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    let name = body["name"].as_str().unwrap_or("").trim().chars().take(40).collect::<String>();
    if name.is_empty() {
        return Err(ApiError::bad_request("name_required"));
    }
    let stype = body["type"]
        .as_str()
        .and_then(ServerType::from_str_upper)
        .ok_or_else(|| ApiError::bad_request("invalid_type"))?;
    let meta = meta_for(stype);
    let max_players = body["maxPlayers"].as_u64().unwrap_or(meta.default_max_players as u64) as u32;
    let memory_mb = body["memoryMB"].as_u64().unwrap_or(meta.default_memory_mb);
    let cpus = body["cpus"].as_f64().unwrap_or(2.0);
    assert_server_limits(&st.store.read().settings, memory_mb, cpus, stype)?;

    let mut version = body["version"].as_str().unwrap_or("").to_string();
    if version.is_empty() || version.eq_ignore_ascii_case("latest") {
        let vs = st.versions.list(stype).await.unwrap_or_else(|_| vec!["latest".into()]);
        version = vs.into_iter().next().unwrap_or_else(|| "latest".into());
    }
    let port = match body["port"].as_u64() {
        Some(p) if (1024..=65535).contains(&p) => p as u16,
        _ => st.next_port(stype)?,
    };

    let mut id_bytes = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut id_bytes);
    let id = hex::encode(id_bytes);

    let mut gopts = default_game_options(stype, &name);
    if let Some(obj) = body["gameOptions"].as_object() {
        for (k, v) in obj {
            gopts.insert(k.clone(), v.clone());
        }
    }

    let server = ServerConfig {
        id: id.clone(),
        name: name.clone(),
        server_type: stype,
        version,
        memory_mb,
        cpus,
        port,
        properties: Properties::default_for(&name, max_players),
        advanced: AdvancedConfig::default(),
        auto_start: true,
        projects: vec![],
        backup: BackupConfig {
            every_hours: body["backup"]["everyHours"].as_u64().unwrap_or(24) as u32,
            ..Default::default()
        },
        domain: None,
        tunnel: None,
        extra_ports: None,
        storage: body["storage"].as_str().filter(|s| !s.is_empty()).map(String::from),
        pregen: None,
        note: body["note"].as_str().filter(|s| !s.is_empty()).map(String::from),
        accent: body["accent"].as_str().filter(|s| !s.is_empty()).map(String::from),
        game_options: if gopts.is_empty() { None } else { Some(gopts) },
        auto_sleep: None,
        auto_restart: None,
        crossplay: false,
        created_at: Utc::now().to_rfc3339(),
    };

    st.store.mutate(|d| d.servers.push(server.clone()));
    let should_start = body["start"].as_bool().unwrap_or(true);
    if should_start {
        st.docker.stage.write().unwrap().insert(id.clone(), "preparing".into());
        st.live.write().unwrap().insert(
            id.clone(),
            LiveState {
                status: "starting".into(),
                ..Default::default()
            },
        );
        let st_bg = st.clone();
        let s_bg = server.clone();
        tokio::spawn(async move {
            let _ = st_bg.docker.start(&s_bg, true).await;
        });
    }

    Ok(Json(json!({ "server": st.server_view(&server) })))
}

async fn patch_server(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let mut restart_needed = false;
    let updated = st.store.update_server(&id, |s| {
        if let Some(v) = b.get("name").and_then(|v| v.as_str()) {
            if !v.trim().is_empty() {
                s.name = v.trim().chars().take(40).collect();
            }
        }
        if let Some(v) = b.get("note").and_then(|v| v.as_str()) {
            s.note = if v.trim().is_empty() { None } else { Some(v.trim().to_string()) };
        }
        if let Some(v) = b.get("accent").and_then(|v| v.as_str()) {
            s.accent = if v.is_empty() { None } else { Some(v.to_string()) };
        }
        if let Some(v) = b.get("memoryMB").and_then(|v| v.as_u64()) {
            if v != s.memory_mb {
                s.memory_mb = v;
                restart_needed = true;
            }
        }
        if let Some(v) = b.get("cpus").and_then(|v| v.as_f64()) {
            s.cpus = v;
        }
        if let Some(v) = b.get("port").and_then(|v| v.as_u64()) {
            if (1024..=65535).contains(&v) && v as u16 != s.port {
                s.port = v as u16;
                restart_needed = true;
            }
        }
        if let Some(v) = b.get("autoStart").and_then(|v| v.as_bool()) {
            s.auto_start = v;
        }
        if let Some(v) = b.get("version").and_then(|v| v.as_str()) {
            if v != s.version {
                s.version = v.to_string();
                restart_needed = true;
            }
        }
        if let Some(p) = b.get("properties").and_then(|v| v.as_object()) {
            if let Some(v) = p.get("motd").and_then(|v| v.as_str()) { s.properties.motd = v.into(); restart_needed = true; }
            if let Some(v) = p.get("maxPlayers").and_then(|v| v.as_u64()) { s.properties.max_players = v as u32; restart_needed = true; }
            if let Some(v) = p.get("difficulty").and_then(|v| v.as_str()) { s.properties.difficulty = v.into(); restart_needed = true; }
            if let Some(v) = p.get("gamemode").and_then(|v| v.as_str()) { s.properties.gamemode = v.into(); restart_needed = true; }
            if let Some(v) = p.get("pvp").and_then(|v| v.as_bool()) { s.properties.pvp = v; restart_needed = true; }
            if let Some(v) = p.get("onlineMode").and_then(|v| v.as_bool()) { s.properties.online_mode = v; restart_needed = true; }
            if let Some(v) = p.get("whitelist").and_then(|v| v.as_bool()) { s.properties.whitelist = v; restart_needed = true; }
            if let Some(v) = p.get("viewDistance").and_then(|v| v.as_u64()) { s.properties.view_distance = v as u32; restart_needed = true; }
        }
        if let Some(bk) = b.get("backup").and_then(|v| v.as_object()) {
            if let Some(v) = bk.get("everyHours").and_then(|v| v.as_u64()) { s.backup.every_hours = v as u32; }
            if let Some(v) = bk.get("keep").and_then(|v| v.as_u64()) { s.backup.keep = v as u32; }
            if let Some(v) = bk.get("mode").and_then(|v| v.as_str()) { s.backup.mode = Some(v.into()); }
        }
        if let Some(go) = b.get("gameOptions").and_then(|v| v.as_object()) {
            let map = s.game_options.get_or_insert_with(HashMap::new);
            for (k, v) in go {
                map.insert(k.clone(), v.clone());
            }
            restart_needed = true;
        }
        if let Some(sl) = b.get("autoSleep").and_then(|v| v.as_object()) {
            let enabled = sl.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let idle_minutes = sl.get("idleMinutes").and_then(|v| v.as_u64()).unwrap_or(20).clamp(5, 1440) as u32;
            s.auto_sleep = Some(AutoSleepConfig { enabled, idle_minutes });
        }
        if let Some(ar) = b.get("autoRestart").and_then(|v| v.as_object()) {
            let enabled = ar.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let hour = ar.get("hour").and_then(|v| v.as_u64()).unwrap_or(4).min(23) as u8;
            let only_when_empty = ar.get("onlyWhenEmpty").and_then(|v| v.as_bool()).unwrap_or(true);
            let prev_last = s.auto_restart.as_ref().and_then(|x| x.last_at.clone());
            s.auto_restart = Some(AutoRestartConfig {
                enabled,
                hour,
                only_when_empty,
                last_at: prev_last,
            });
        }
    })?;
    st.docker.set_cpus(&id, updated.cpus).await;
    Ok(Json(json!({
        "server": st.server_view(&updated),
        "restartNeeded": restart_needed && st.docker.is_running(&id).await,
    })))
}

#[derive(Deserialize)]
struct DeleteServerQuery {
    #[serde(rename = "deleteFiles")]
    delete_files: Option<String>,
}

async fn delete_server(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<DeleteServerQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    st.sleep.stop_listener(&id);
    st.problems.write().unwrap().remove(&id);
    st.last_active.write().unwrap().remove(&id);
    st.docker.stage.write().unwrap().remove(&id);
    st.docker.pulling.write().unwrap().remove(&id);
    st.docker.stopping.write().unwrap().remove(&id);
    st.live.write().unwrap().remove(&id);
    let _ = st.docker.remove(&id).await;
    st.store.mutate(|d| d.servers.retain(|x| x.id != id));
    if q.delete_files.as_deref() != Some("false") {
        let dir = st.cfg.server_dir(&id, s.storage.as_deref());
        let _ = fs::remove_dir_all(dir);
    }
    Ok(Json(json!({ "ok": true })))
}

async fn import_server(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    if st.docker.is_running(&id).await {
        return Err(ApiError::conflict("server_running"));
    }
    let field = mp
        .next_field()
        .await
        .map_err(|_| ApiError::bad_request("bad_request"))?
        .ok_or_else(|| ApiError::bad_request("bad_request"))?;
    let fname = field.file_name().unwrap_or("archive.zip").to_lowercase();
    let is_zip = fname.ends_with(".zip");
    let is_tar = fname.ends_with(".tar.gz") || fname.ends_with(".tgz");
    if !is_zip && !is_tar {
        return Err(ApiError::bad_request("invalid_archive"));
    }
    let bytes = field.bytes().await.map_err(|_| ApiError::bad_request("bad_request"))?;
    let tmp = std::env::temp_dir().join(format!(
        "zimamc-import-{}-{}.{}",
        id,
        Utc::now().timestamp_millis(),
        if is_zip { "zip" } else { "tar.gz" }
    ));
    fs::write(&tmp, &bytes)?;
    let dest = st.cfg.server_dir(&id, s.storage.as_deref());
    let cfg = st.cfg.clone();
    let res = tokio::task::spawn_blocking(move || {
        let r = if is_zip {
            extract_zip_smart(&tmp, &dest, false)
        } else {
            extract_tar_gz_smart(&tmp, &dest)
        };
        let _ = fs::remove_file(&tmp);
        chown_for_server(&dest, &cfg);
        r
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    res?;
    Ok(Json(json!({ "ok": true })))
}

async fn start_server(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    st.sleep.stop_listener(&id);
    st.problems.write().unwrap().remove(&id);
    st.docker.stage.write().unwrap().insert(id.clone(), "preparing".into());
    st.live.write().unwrap().insert(id.clone(), LiveState { status: "starting".into(), ..Default::default() });
    let st_bg = st.clone();
    tokio::spawn(async move {
        let _ = st_bg.docker.start(&s, false).await;
    });
    Ok(Json(json!({ "ok": true })))
}

async fn stop_server(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    st.sleep.stop_listener(&id);
    let st_bg = st.clone();
    tokio::spawn(async move {
        let _ = st_bg.docker.stop(&id).await;
    });
    Ok(Json(json!({ "ok": true })))
}

async fn enable_crossplay(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let (dir_name, geyser_url, floodgate_url, geyser_file, floodgate_file) = match s.server_type {
        ServerType::Paper | ServerType::Folia => (
            "plugins",
            "https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/spigot",
            "https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/spigot",
            "Geyser-Spigot.jar",
            "floodgate-spigot.jar",
        ),
        ServerType::Fabric => (
            "mods",
            "https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/fabric",
            "https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/fabric",
            "Geyser-Fabric.jar",
            "floodgate-fabric.jar",
        ),
        _ => return Err(ApiError::bad_request("bad_request")),
    };
    let dir = st.cfg.server_dir(&id, s.storage.as_deref()).join(dir_name);
    fs::create_dir_all(&dir)?;
    for (url, fname) in [(geyser_url, geyser_file), (floodgate_url, floodgate_file)] {
        let bytes = st
            .http
            .get(url)
            .header("User-Agent", "ZimaMC")
            .send()
            .await?
            .error_for_status()
            .map_err(|_| ApiError::bad_gateway("download_failed"))?
            .bytes()
            .await?;
        let dest = safe_join(&dir, fname)?;
        fs::write(&dest, &bytes)?;
        chown_for_server(&dest, &st.cfg);
    }
    st.store.update_server(&id, |x| {
        x.crossplay = true;
        let ports = x.extra_ports.get_or_insert_with(Vec::new);
        if !ports.iter().any(|p| p.service.as_deref() == Some("geyser")) {
            ports.push(ExtraPort {
                container_port: 19132,
                host_port: 19132,
                protocol: "udp".into(),
                label: "Bedrock Crossplay (Geyser)".into(),
                service: Some("geyser".into()),
            });
        }
    })?;
    Ok(Json(json!({ "ok": true, "restartNeeded": st.docker.is_running(&id).await })))
}

async fn disable_crossplay(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let dir_name = if s.server_type == ServerType::Fabric { "mods" } else { "plugins" };
    let dir = st.cfg.server_dir(&id, s.storage.as_deref()).join(dir_name);
    for f in ["Geyser-Spigot.jar", "floodgate-spigot.jar", "Geyser-Fabric.jar", "floodgate-fabric.jar"] {
        let _ = fs::remove_file(dir.join(f));
    }
    st.store.update_server(&id, |x| {
        x.crossplay = false;
        if let Some(ports) = &mut x.extra_ports {
            ports.retain(|p| p.service.as_deref() != Some("geyser"));
        }
    })?;
    Ok(Json(json!({ "ok": true, "restartNeeded": st.docker.is_running(&id).await })))
}

async fn restart_server(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let st_bg = st.clone();
    tokio::spawn(async move {
        let _ = st_bg.docker.stop(&s.id).await;
        let _ = st_bg.docker.start(&s, false).await;
    });
    Ok(Json(json!({ "ok": true })))
}

async fn update_image(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    st.docker.stage.write().unwrap().insert(id.clone(), "pulling".into());
    let st_bg = st.clone();
    tokio::spawn(async move {
        let was_up = st_bg.docker.is_running(&s.id).await;
        let spec = crate::games::docker_spec(&s, &st_bg.cfg);
        if st_bg.docker.pull_image(&s.id, &spec.image).await.is_ok() && was_up {
            let _ = st_bg.docker.stop(&s.id).await;
            let _ = st_bg.docker.start(&s, false).await;
        }
        st_bg.docker.stage.write().unwrap().remove(&s.id);
    });
    Ok(Json(json!({ "ok": true })))
}

async fn kill_server(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    st.docker.kill(&id).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn send_command(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    let cmd = b["command"].as_str().unwrap_or("").trim_start_matches('/').trim();
    if cmd.is_empty() {
        return Err(ApiError::bad_request("empty_command"));
    }
    if !st.docker.is_running(&id).await {
        return Err(ApiError::conflict("server_offline"));
    }
    let output = st.docker.rcon(&id, cmd).await?;
    Ok(Json(json!({ "output": output })))
}

async fn ws_console(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    let _ = st.store.server(&id)?;
    Ok(ws.on_upgrade(move |mut socket| async move {
        loop {
            if let Ok(mut stream) = st.docker.logs_stream(&id, 300) {
                while let Some(item) = stream.next().await {
                    match item {
                        Ok(LogOutput::StdOut { message }) | Ok(LogOutput::StdErr { message }) => {
                            let text = String::from_utf8_lossy(&message).to_string();
                            if socket.send(Message::Text(text.into())).await.is_err() {
                                return;
                            }
                        }
                        Err(_) => break,
                        _ => {}
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
            if socket.send(Message::Ping(vec![].into())).await.is_err() {
                return;
            }
        }
    }))
}

async fn get_pregen(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    Ok(Json(json!({ "pregen": s.pregen, "progress": null })))
}

async fn get_content(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    Ok(Json(json!({ "items": [] })))
}

async fn get_commands(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    Ok(Json(json!({ "plugins": [], "live": null, "known": [] })))
}

// ---- Modrinth & Java MC plugins/mods ----

async fn get_projects(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let manual = st.modrinth.manual_jars(&s);
    Ok(Json(json!({ "installed": s.projects, "manual": manual })))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
    offset: Option<u32>,
    category: Option<String>,
}

async fn search_projects(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let res = st
        .modrinth
        .search(&s, q.q.as_deref().unwrap_or(""), q.offset.unwrap_or(0), q.category.as_deref())
        .await?;
    Ok(Json(res))
}

async fn project_categories(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    Ok(Json(json!({ "categories": st.modrinth.categories(&s).await? })))
}

async fn project_details(
    State(st): State<Arc<AppState>>,
    AxumPath((id, pid)): AxumPath<(String, String)>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    Ok(Json(st.modrinth.details(&s, &pid).await?))
}

async fn install_project(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let pid = b["projectId"].as_str().unwrap_or("");
    let installed = st.modrinth.install(&s, pid).await?;
    st.store.update_server(&id, |x| {
        for p in &installed {
            x.projects.retain(|q| q.project_id != p.project_id);
            x.projects.push(p.clone());
        }
    })?;
    Ok(Json(json!({
        "installed": installed,
        "restartNeeded": st.docker.is_running(&id).await,
    })))
}

async fn uninstall_project(
    State(st): State<Arc<AppState>>,
    AxumPath((id, pid)): AxumPath<(String, String)>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    st.modrinth.uninstall(&s, &pid)?;
    st.store.update_server(&id, |x| x.projects.retain(|p| p.project_id != pid))?;
    Ok(Json(json!({
        "ok": true,
        "restartNeeded": st.docker.is_running(&id).await,
    })))
}

#[derive(Deserialize)]
struct FileQuery {
    file: String,
}

async fn delete_manual_project(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<FileQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
    let dir = st.cfg.server_dir(&id, s.storage.as_deref()).join(kind.dir);
    let base = std::path::Path::new(&q.file)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| ApiError::bad_request("invalid_path"))?;
    remove(&dir, base)?;
    Ok(Json(json!({ "ok": true })))
}

async fn project_updates(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    Ok(Json(json!({ "updates": st.modrinth.check_updates(&s).await })))
}

async fn update_all_projects(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let updates = st.modrinth.check_updates(&s).await;
    let count = updates.len();
    for u in updates {
        if let Some(pid) = u["projectId"].as_str() {
            let cur = st.store.server(&id)?;
            if let Ok(inst) = st.modrinth.install(&cur, pid).await {
                let _ = st.store.update_server(&id, |x| {
                    for p in inst {
                        x.projects.retain(|q| q.project_id != p.project_id);
                        x.projects.push(p);
                    }
                });
            }
        }
    }
    Ok(Json(json!({
        "updated": count,
        "restartNeeded": count > 0 && st.docker.is_running(&id).await,
    })))
}

async fn install_project_url(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
    let parsed = Url::parse(b["url"].as_str().unwrap_or("").trim()).map_err(|_| ApiError::bad_request("invalid_url"))?;
    if parsed.scheme() != "https" {
        return Err(ApiError::bad_request("invalid_url"));
    }
    let dir = st.cfg.server_dir(&id, s.storage.as_deref()).join(kind.dir);
    fs::create_dir_all(&dir)?;
    let guessed = parsed.path_segments().and_then(|mut s| s.next_back()).filter(|v| !v.is_empty()).unwrap_or("plugin.jar");
    let mut fname: String = b["fileName"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(guessed)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();
    if !fname.to_lowercase().ends_with(".jar") {
        fname.push_str(".jar");
    }
    let bytes = st.http.get(parsed.as_str()).send().await?.error_for_status().map_err(|_| ApiError::bad_gateway("download_failed"))?.bytes().await?;
    let dest = safe_join(&dir, &fname)?;
    fs::write(&dest, &bytes)?;
    chown_for_server(&dest, &st.cfg);
    Ok(Json(json!({ "fileName": fname, "restartNeeded": st.docker.is_running(&id).await })))
}

async fn upload_project_jars(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
    let dir = st.cfg.server_dir(&id, s.storage.as_deref()).join(kind.dir);
    fs::create_dir_all(&dir)?;
    let mut count = 0u32;
    while let Some(field) = mp.next_field().await.map_err(|_| ApiError::bad_request("bad_request"))? {
        let name = field.file_name().unwrap_or("").to_string();
        if !name.to_lowercase().ends_with(".jar") {
            return Err(ApiError::bad_request("invalid_addon_file"));
        }
        let dest = safe_join(&dir, &name)?;
        let bytes = field.bytes().await.map_err(|_| ApiError::bad_request("bad_request"))?;
        fs::write(&dest, &bytes)?;
        chown_for_server(&dest, &st.cfg);
        count += 1;
    }
    Ok(Json(json!({ "uploaded": count, "restartNeeded": st.docker.is_running(&id).await })))
}

// ---- Unified Game Addons ----

async fn get_addons(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let spec = addon_spec(s.server_type).ok_or_else(|| ApiError::bad_request("bad_request"))?;
    let installed = st.addons.list_installed(&s)?;
    Ok(Json(json!({ "spec": spec, "installed": installed })))
}

async fn get_pumpkin_plugins(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let installed = st.addons.list_installed(&s)?;
    Ok(Json(json!({ "plugins": installed })))
}

async fn search_addons(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let items = st.addons.search(&s, q.q.as_deref().unwrap_or("")).await?;
    Ok(Json(json!({ "items": items })))
}

async fn install_addon(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let spec = addon_spec(s.server_type).ok_or_else(|| ApiError::bad_request("bad_request"))?;
    let mut url = b["url"].as_str().unwrap_or("").trim().to_string();
    let mut fname = b["fileName"].as_str().map(String::from);
    if url.is_empty() {
        if let Some(repo) = b["repo"].as_str() {
            let (u, f) = st.addons.resolve_github_asset(repo.trim(), &spec.extensions[0]).await?;
            url = u;
            if fname.is_none() {
                fname = Some(f);
            }
        }
    }
    if url.is_empty() {
        return Err(ApiError::bad_request("invalid_url"));
    }
    let file_name = st.addons.install_from_url(&s, &url, fname.as_deref()).await?;
    Ok(Json(json!({ "fileName": file_name, "restartNeeded": st.docker.is_running(&id).await })))
}

async fn upload_addons(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let spec = addon_spec(s.server_type).ok_or_else(|| ApiError::bad_request("bad_request"))?;
    let dir = st.addons.addons_dir(&s)?;
    fs::create_dir_all(&dir)?;
    let mut count = 0u32;
    while let Some(field) = mp.next_field().await.map_err(|_| ApiError::bad_request("bad_request"))? {
        let name = field.file_name().unwrap_or("").to_string();
        if !spec.extensions.iter().any(|e| name.to_lowercase().ends_with(e)) {
            return Err(ApiError::bad_request("invalid_addon_file"));
        }
        let bytes = field.bytes().await.map_err(|_| ApiError::bad_request("bad_request"))?;
        if s.server_type == ServerType::Valheim && name.to_lowercase().ends_with(".zip") {
            let tmp = std::env::temp_dir().join(format!("zimamc-up-{}-{}.zip", Utc::now().timestamp_millis(), count));
            fs::write(&tmp, &bytes)?;
            let slug = name.trim_end_matches(".zip");
            let target = safe_join(&dir, slug)?;
            let r = extract_zip_smart(&tmp, &target, true);
            let _ = fs::remove_file(&tmp);
            r?;
            chown_for_server(&target, &st.cfg);
        } else {
            let dest = safe_join(&dir, &name)?;
            fs::write(&dest, &bytes)?;
            chown_for_server(&dest, &st.cfg);
        }
        count += 1;
    }
    Ok(Json(json!({ "uploaded": count, "restartNeeded": st.docker.is_running(&id).await })))
}

async fn delete_addon(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<FileQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    st.addons.remove_installed(&s, &q.file)?;
    Ok(Json(json!({ "ok": true, "restartNeeded": st.docker.is_running(&id).await })))
}

// ---- Players ----

async fn get_players(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let dir = st.cfg.server_dir(&id, s.storage.as_deref());
    let read_names = |file: &str| -> Vec<String> {
        fs::read_to_string(dir.join(file))
            .ok()
            .and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok())
            .map(|arr| arr.into_iter().filter_map(|v| v["name"].as_str().map(String::from)).collect())
            .unwrap_or_default()
    };
    let live = st.live.read().unwrap().get(&id).cloned().unwrap_or_default();
    Ok(Json(json!({
        "online": { "online": live.players_online, "max": live.players_max, "names": live.player_names },
        "whitelist": read_names("whitelist.json"),
        "ops": read_names("ops.json"),
        "banned": read_names("banned-players.json"),
        "whitelistEnabled": s.properties.whitelist,
    })))
}

async fn post_player(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    let list = b["list"].as_str().unwrap_or("");
    let name = b["name"].as_str().unwrap_or("").trim();
    let add = b["add"].as_bool().unwrap_or(true);
    let cmd = match (list, add) {
        ("whitelist", true) => format!("whitelist add {name}"),
        ("whitelist", false) => format!("whitelist remove {name}"),
        ("ops", true) => format!("op {name}"),
        ("ops", false) => format!("deop {name}"),
        ("banned", true) => format!("ban {name}"),
        ("banned", false) => format!("pardon {name}"),
        _ => return Err(ApiError::bad_request("bad_request")),
    };
    let output = st.docker.rcon(&id, &cmd).await?;
    Ok(Json(json!({ "output": output })))
}

async fn kick_player(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    let name = b["name"].as_str().unwrap_or("").trim();
    let output = st.docker.rcon(&id, &format!("kick {name}")).await?;
    Ok(Json(json!({ "output": output })))
}

// ---- Files ----

#[derive(Deserialize)]
struct PathQuery {
    path: Option<String>,
}

async fn list_files(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    let entries = list_dir(&root, q.path.as_deref().unwrap_or(""))?;
    Ok(Json(json!({ "entries": entries })))
}

async fn read_file_content(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    let content = read_text(&root, q.path.as_deref().unwrap_or(""))?;
    Ok(Json(json!({ "content": content })))
}

async fn write_file_content(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    write_text(&root, b["path"].as_str().unwrap_or(""), b["content"].as_str().unwrap_or(""), &st.cfg)?;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_file(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    remove(&root, q.path.as_deref().unwrap_or(""))?;
    Ok(Json(json!({ "ok": true })))
}

async fn mkdir_file(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    mkdir(&root, b["path"].as_str().unwrap_or(""), &st.cfg)?;
    Ok(Json(json!({ "ok": true })))
}

async fn rename_file(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    rename(&root, b["from"].as_str().unwrap_or(""), b["to"].as_str().unwrap_or(""))?;
    Ok(Json(json!({ "ok": true })))
}

async fn upload_files(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PathQuery>,
    mut mp: Multipart,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    let dir = safe_join(&root, q.path.as_deref().unwrap_or(""))?;
    fs::create_dir_all(&dir)?;
    let mut count = 0u32;
    while let Some(field) = mp.next_field().await.map_err(|_| ApiError::bad_request("bad_request"))? {
        let name = field.file_name().unwrap_or("file").to_string();
        let base = std::path::Path::new(&name).file_name().and_then(|n| n.to_str()).unwrap_or("file");
        let dest = safe_join(&dir, base)?;
        let bytes = field.bytes().await.map_err(|_| ApiError::bad_request("bad_request"))?;
        fs::write(&dest, &bytes)?;
        chown_for_server(&dest, &st.cfg);
        count += 1;
    }
    Ok(Json(json!({ "uploaded": count })))
}

async fn download_file(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Response> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    let p = safe_join(&root, q.path.as_deref().unwrap_or(""))?;
    if p.is_dir() {
        return Err(ApiError::bad_request("is_directory"));
    }
    let bytes = fs::read(&p)?;
    let name = p.file_name().unwrap().to_string_lossy().replace('"', "");
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream")),
            (
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).unwrap(),
            ),
        ],
        bytes,
    )
        .into_response())
}

async fn download_all_files(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Response> {
    let s = st.store.server(&id)?;
    let root = st.cfg.server_dir(&id, s.storage.as_deref());
    let rel = q.path.as_deref().unwrap_or("").trim();
    let dir = safe_join(&root, rel)?;
    let label_raw = if rel.is_empty() {
        s.name.clone()
    } else {
        dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "folder".into())
    };
    let label: String = label_raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();
    let bytes = tokio::task::spawn_blocking(move || pack_dir_tar_gz(&dir))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/gzip")),
            (
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&format!("attachment; filename=\"{label}.tar.gz\"")).unwrap(),
            ),
        ],
        bytes,
    )
        .into_response())
}

// ---- Backups ----

async fn list_backups(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    Ok(Json(json!({
        "backups": st.backups.list(&id),
        "running": st.backups.is_running(&id),
        "schedule": s.backup,
        "diskBytes": st.backups.usage(&id),
    })))
}

async fn create_backup(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let bk = st.backups.clone();
    let file = tokio::task::spawn_blocking(move || bk.create(&s, false))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(json!({ "file": file })))
}

async fn restore_backup(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    if st.docker.is_running(&id).await {
        return Err(ApiError::conflict("stop_server_first"));
    }
    let file = b["file"].as_str().unwrap_or("").to_string();
    let bk = st.backups.clone();
    tokio::task::spawn_blocking(move || bk.restore(&s, &file))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_backup(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<FileQuery>,
) -> ApiResult<Json<Value>> {
    let _ = st.store.server(&id)?;
    st.backups.remove(&id, &q.file)?;
    Ok(Json(json!({ "ok": true })))
}

async fn download_backup(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<FileQuery>,
) -> ApiResult<Response> {
    let _ = st.store.server(&id)?;
    let bk = st.backups.clone();
    let file = q.file;
    let (name, bytes) = tokio::task::spawn_blocking(move || bk.download_bytes(&id, &file))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/gzip")),
            (
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).unwrap(),
            ),
        ],
        bytes,
    )
        .into_response())
}

// ---- Storage & Network ----

async fn get_storage(State(st): State<Arc<AppState>>) -> Json<Value> {
    let data = st.store.read();
    let mut extra: Vec<String> = data.servers.iter().filter_map(|s| s.storage.clone()).collect();
    if let Some(b) = &data.settings.backups_storage {
        extra.push(b.clone());
    }
    let locations = list_locations(&st.cfg, &extra);
    let backups = data
        .settings
        .backups_storage
        .unwrap_or_else(|| locations.first().map(|l| l.path.clone()).unwrap_or_default());
    Json(json!({
        "locations": locations,
        "backups": backups,
        "backupsMove": null,
        "mountHint": !st.cfg.is_windows && locations.len() == 1,
    }))
}

async fn check_storage(Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    let base = prepare_base(b["path"].as_str().unwrap_or(""))?;
    let (free_bytes, total_bytes) = space_of(&PathBuf::from(&base));
    Ok(Json(json!({ "path": base, "freeBytes": free_bytes, "totalBytes": total_bytes })))
}

async fn browse_storage(State(st): State<Arc<AppState>>, Query(q): Query<PathQuery>) -> ApiResult<Json<Value>> {
    Ok(Json(serde_json::to_value(browse(&st.cfg, q.path.as_deref())?).unwrap()))
}

async fn get_network(State(st): State<Arc<AppState>>) -> Json<Value> {
    let s = st.store.read().settings;
    let pub_ip = match s.network.public_ip {
        Some(p) => Some(p),
        None => st.network.public_ip(false).await,
    };
    let cgnat = pub_ip.as_deref().map(is_cgnat).unwrap_or(false);
    let playit_connected = s.playit.is_some();
    let agent_running = if playit_connected { st.docker.agent_running().await } else { false };
    Json(json!({
        "lanIp": s.network.lan_ip.or_else(lan_ip),
        "publicIp": pub_ip,
        "cgnat": cgnat,
        "upnp": s.network.upnp,
        "cloudflare": { "connected": s.cloudflare.is_some(), "tokenUrl": cloudflare_token_url() },
        "playit": { "connected": playit_connected, "agentRunning": agent_running },
    }))
}

async fn connect_cloudflare(State(st): State<Arc<AppState>>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    let token = b["token"].as_str().unwrap_or("").trim().to_string();
    st.network.cf_verify(&token).await?;
    let zones = st.network.cf_zones(&token).await?;
    if zones.is_empty() {
        return Err(ApiError::bad_request("cloudflare_no_zones"));
    }
    st.store.mutate(|d| {
        d.settings.cloudflare = Some(crate::store::CloudflareConfig { token });
    });
    Ok(Json(json!({ "zones": zones })))
}

async fn cloudflare_zones(State(st): State<Arc<AppState>>) -> ApiResult<Json<Value>> {
    let token = st
        .store
        .read()
        .settings
        .cloudflare
        .map(|c| c.token)
        .ok_or_else(|| ApiError::bad_request("cloudflare_not_connected"))?;
    Ok(Json(json!({ "zones": st.network.cf_zones(&token).await? })))
}

async fn disconnect_cloudflare(State(st): State<Arc<AppState>>) -> Json<Value> {
    let data = st.store.read();
    if let Some(cf) = data.settings.cloudflare {
        for s in data.servers {
            if let Some(dom) = s.domain {
                if let Some(id) = dom.a_record_id {
                    st.network.cf_delete_record(&cf.token, &dom.zone_id, &id).await;
                }
                if let Some(id) = dom.srv_record_id {
                    st.network.cf_delete_record(&cf.token, &dom.zone_id, &id).await;
                }
            }
        }
    }
    st.store.mutate(|d| {
        d.settings.cloudflare = None;
        for s in &mut d.servers {
            s.domain = None;
        }
    });
    Json(json!({ "ok": true }))
}

async fn set_domain(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(b): Json<Value>,
) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let zone_id = b["zoneId"].as_str().unwrap_or("").trim().to_string();
    let zone_name = b["zoneName"].as_str().unwrap_or("").trim().to_string();
    let name = b["name"].as_str().unwrap_or("").trim().to_string();
    if zone_id.is_empty() || zone_name.is_empty() || !is_valid_subdomain(&name) {
        return Err(ApiError::bad_request("invalid_domain"));
    }
    let token = st
        .store
        .read()
        .settings
        .cloudflare
        .map(|c| c.token)
        .ok_or_else(|| ApiError::bad_request("cloudflare_not_connected"))?;
    let host = fqdn(&name, &zone_name);
    let ip = st
        .store
        .read()
        .settings
        .network
        .public_ip
        .or(st.network.public_ip(false).await)
        .ok_or_else(|| ApiError::bad_gateway("public_ip_unknown"))?;
    let known_a = s.domain.as_ref().filter(|d| d.zone_id == zone_id).and_then(|d| d.a_record_id.as_deref());
    let known_srv = s.domain.as_ref().filter(|d| d.zone_id == zone_id).and_then(|d| d.srv_record_id.as_deref());
    let (a_id, srv_id) = st
        .network
        .cf_apply_domain(&token, &zone_id, &host, &ip, s.port, known_a, known_srv)
        .await?;
    st.store.update_server(&id, |x| {
        x.domain = Some(crate::store::DomainConfig {
            zone_id,
            zone_name,
            name,
            a_record_id: Some(a_id),
            srv_record_id: srv_id,
        });
    })?;
    Ok(Json(json!({ "domain": host })))
}

async fn delete_domain(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    if let (Some(cf), Some(dom)) = (st.store.read().settings.cloudflare, s.domain) {
        if let Some(aid) = dom.a_record_id {
            st.network.cf_delete_record(&cf.token, &dom.zone_id, &aid).await;
        }
        if let Some(sid) = dom.srv_record_id {
            st.network.cf_delete_record(&cf.token, &dom.zone_id, &sid).await;
        }
    }
    st.store.update_server(&id, |x| x.domain = None)?;
    Ok(Json(json!({ "ok": true })))
}

async fn start_playit_claim(State(st): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "url": st.network.playit_start_claim() }))
}

async fn poll_playit_claim(State(st): State<Arc<AppState>>) -> ApiResult<Json<Value>> {
    if st.store.read().settings.playit.is_some() {
        return Ok(Json(json!({ "state": "Connected" })));
    }
    let (state, secret) = st.network.playit_poll_claim().await?;
    if let Some(sec) = secret {
        st.store.mutate(|d| {
            d.settings.playit = Some(crate::store::PlayitConfig {
                secret_key: sec.clone(),
                agent_id: None,
            });
        });
        let _ = st.docker.start_playit(&sec).await;
    }
    Ok(Json(json!({ "state": state })))
}

async fn disconnect_playit(State(st): State<Arc<AppState>>) -> Json<Value> {
    let data = st.store.read();
    if let Some(pl) = data.settings.playit {
        for s in data.servers {
            if let Some(t) = s.tunnel {
                st.network.playit_delete_tunnel(&pl.secret_key, &t.tunnel_id).await;
            }
        }
    }
    st.docker.stop_playit().await;
    st.store.mutate(|d| {
        d.settings.playit = None;
        for s in &mut d.servers {
            s.tunnel = None;
        }
    });
    Json(json!({ "ok": true }))
}

async fn enable_tunnel(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    if let Some(t) = s.tunnel {
        return Ok(Json(json!({ "tunnel": t })));
    }
    let pl = st
        .store
        .read()
        .settings
        .playit
        .ok_or_else(|| ApiError::bad_request("playit_not_connected"))?;
    let agent_id = match pl.agent_id {
        Some(a) => a,
        None => {
            let a = st.network.playit_agent_id(&pl.secret_key).await?;
            st.store.mutate(|d| {
                if let Some(p) = &mut d.settings.playit {
                    p.agent_id = Some(a.clone());
                }
            });
            a
        }
    };
    if !st.docker.agent_running().await {
        let _ = st.docker.start_playit(&pl.secret_key).await;
    }
    let tunnel_id = st
        .network
        .playit_create_tunnel(&pl.secret_key, &agent_id, &format!("ZimaMC {}", s.name), s.port)
        .await?;
    let tunnel = crate::store::TunnelConfig { tunnel_id, address: None };
    st.store.update_server(&id, |x| x.tunnel = Some(tunnel.clone()))?;
    Ok(Json(json!({ "tunnel": tunnel })))
}

async fn disable_tunnel(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    if let (Some(pl), Some(t)) = (st.store.read().settings.playit, s.tunnel) {
        st.network.playit_delete_tunnel(&pl.secret_key, &t.tunnel_id).await;
    }
    st.store.update_server(&id, |x| x.tunnel = None)?;
    Ok(Json(json!({ "ok": true })))
}

async fn open_server_port(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let udp = meta_for(s.server_type).protocol == "udp";
    st.network.open_port(s.port, udp).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn check_server_reachable(State(st): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult<Json<Value>> {
    let s = st.store.server(&id)?;
    let target = if let Some(d) = &s.domain {
        fqdn(&d.name, &d.zone_name)
    } else if let Some(ip) = st.store.read().settings.network.public_ip.or(st.network.public_ip(false).await) {
        format!("{ip}:{}", s.port)
    } else {
        return Err(ApiError::bad_gateway("public_ip_unknown"));
    };
    let mut res = st.network.check_reachable(&target).await;
    if let Some(obj) = res.as_object_mut() {
        obj.insert("target".into(), json!(target));
        obj.insert("portMapped".into(), json!(st.network.is_mapped(s.port)));
    }
    Ok(Json(res))
}

async fn post_benchmark() -> Json<Value> {
    Json(json!({ "ok": true }))
}

async fn get_pregen_estimate(State(st): State<Arc<AppState>>) -> Json<Value> {
    let (free_bytes, _) = space_of(&st.cfg.data_dir);
    Json(json!({
        "ready": true,
        "chunksPerSecond": 45,
        "bytesPerChunk": 6144,
        "diskMBps": 200,
        "freeBytes": free_bytes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use tower::ServiceExt;

    #[tokio::test]
    async fn status_setup_and_login_flow() {
        let tmp = std::env::temp_dir().join(format!("zimamc-rs-test-{}", Utc::now().timestamp_nanos_opt().unwrap_or(0)));
        let mut cfg = Config::from_env();
        cfg.data_dir = tmp.clone();
        cfg.servers_dir = tmp.join("servers");
        cfg.backups_dir = tmp.join("backups");
        cfg.store_file = tmp.join("zimamc.json");
        cfg.sessions_file = tmp.join("sessions.json");

        let state = AppState::new(cfg);
        let app = build_router(state);

        // 1. /api/status before setup
        let res = app
            .clone()
            .oneshot(Request::builder().uri("/api/status").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: Value = serde_json::from_slice(&to_bytes(res.into_body(), 1024 * 1024).await.unwrap()).unwrap();
        assert_eq!(body["setUp"], false);
        assert_eq!(body["loggedIn"], false);

        // 2. /api/servers without login -> 401
        let res = app
            .clone()
            .oneshot(Request::builder().uri("/api/servers").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // 3. /api/setup -> sets password + cookie
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/setup")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"password":"secret123","language":"cs"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let cookie = res.headers().get(header::SET_COOKIE).unwrap().to_str().unwrap().split(';').next().unwrap().to_string();

        // 4. /api/system with cookie -> 200 with host RAM & zimamcMemoryMB
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/system")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let sys: Value = serde_json::from_slice(&to_bytes(res.into_body(), 1024 * 1024).await.unwrap()).unwrap();
        assert!(sys["host"]["memoryMB"].as_u64().unwrap() > 0);
        assert!(sys["zimamcMemoryMB"].as_u64().is_some());

        let _ = fs::remove_dir_all(&tmp);
    }
}
