use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::RwLock,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use crate::error::{ApiError, ApiResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ServerType {
    Paper,
    Folia,
    Pumpkin,
    Vanilla,
    Fabric,
    Forge,
    Bedrock,
    Valheim,
    Factorio,
    Palworld,
    Terraria,
    Vintagestory,
}

impl ServerType {
    pub fn from_str_upper(s: &str) -> Option<Self> {
        match s.to_uppercase().as_str() {
            "PAPER" => Some(Self::Paper),
            "FOLIA" => Some(Self::Folia),
            "PUMPKIN" => Some(Self::Pumpkin),
            "VANILLA" => Some(Self::Vanilla),
            "FABRIC" => Some(Self::Fabric),
            "FORGE" => Some(Self::Forge),
            "BEDROCK" => Some(Self::Bedrock),
            "VALHEIM" => Some(Self::Valheim),
            "FACTORIO" => Some(Self::Factorio),
            "PALWORLD" => Some(Self::Palworld),
            "TERRARIA" => Some(Self::Terraria),
            "VINTAGESTORY" => Some(Self::Vintagestory),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Paper => "PAPER",
            Self::Folia => "FOLIA",
            Self::Pumpkin => "PUMPKIN",
            Self::Vanilla => "VANILLA",
            Self::Fabric => "FABRIC",
            Self::Forge => "FORGE",
            Self::Bedrock => "BEDROCK",
            Self::Valheim => "VALHEIM",
            Self::Factorio => "FACTORIO",
            Self::Palworld => "PALWORLD",
            Self::Terraria => "TERRARIA",
            Self::Vintagestory => "VINTAGESTORY",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledProject {
    pub project_id: String,
    pub version_id: String,
    pub title: String,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraPort {
    pub container_port: u16,
    pub host_port: u16,
    pub protocol: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Properties {
    pub motd: String,
    pub max_players: u32,
    pub difficulty: String,
    pub gamemode: String,
    pub pvp: bool,
    pub online_mode: bool,
    pub whitelist: bool,
    pub view_distance: u32,
}

impl Properties {
    pub fn default_for(name: &str, max_players: u32) -> Self {
        Self {
            motd: name.to_string(),
            max_players,
            difficulty: "normal".into(),
            gamemode: "survival".into(),
            pvp: true,
            online_mode: true,
            whitelist: false,
            view_distance: 10,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub java_image_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jvm_flags: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_env: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupConfig {
    pub every_hours: u32,
    pub keep: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

impl Default for BackupConfig {
    fn default() -> Self {
        Self {
            every_hours: 24,
            keep: 7,
            last_at: None,
            mode: Some("incremental".into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainConfig {
    pub zone_id: String,
    pub zone_name: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub a_record_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub srv_record_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelConfig {
    pub tunnel_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PregenConfig {
    pub radius: u32,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoSleepConfig {
    pub enabled: bool,
    pub idle_minutes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoRestartConfig {
    pub enabled: bool,
    pub hour: u8,
    #[serde(default = "default_true")]
    pub only_when_empty: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub server_type: ServerType,
    pub version: String,
    #[serde(rename = "memoryMB")]
    pub memory_mb: u64,
    pub cpus: f64,
    pub port: u16,
    pub properties: Properties,
    #[serde(default)]
    pub advanced: AdvancedConfig,
    pub auto_start: bool,
    #[serde(default)]
    pub projects: Vec<InstalledProject>,
    #[serde(default)]
    pub backup: BackupConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub domain: Option<DomainConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tunnel: Option<TunnelConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_ports: Option<Vec<ExtraPort>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pregen: Option<PregenConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game_options: Option<HashMap<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_sleep: Option<AutoSleepConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_restart: Option<AutoRestartConfig>,
    #[serde(default)]
    pub crossplay: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthConfig {
    pub salt: String,
    pub hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    #[serde(rename = "memoryMB", default)]
    pub memory_mb: u64,
    #[serde(default)]
    pub cpus: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lan_ip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_ip: Option<String>,
    #[serde(default = "default_true")]
    pub upnp: bool,
}

fn default_true() -> bool {
    true
}

impl Default for NetworkSettings {
    fn default() -> Self {
        Self {
            lan_ip: None,
            public_ip: None,
            upnp: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareConfig {
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayitConfig {
    pub secret_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkResult {
    pub cpu_score: f64,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_lang")]
    pub language: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_scheme: Option<String>,
    #[serde(default)]
    pub show_advanced: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<AuthConfig>,
    #[serde(default)]
    pub limits: Limits,
    #[serde(default)]
    pub network: NetworkSettings,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloudflare: Option<CloudflareConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playit: Option<PlayitConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backups_storage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub benchmark: Option<BenchmarkResult>,
}

fn default_lang() -> String {
    "en".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            language: "en".into(),
            theme: None,
            color_scheme: None,
            show_advanced: false,
            auth: None,
            limits: Limits::default(),
            network: NetworkSettings::default(),
            cloudflare: None,
            playit: None,
            backups_storage: None,
            benchmark: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoreData {
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub servers: Vec<ServerConfig>,
}

pub struct Store {
    file: PathBuf,
    data: RwLock<StoreData>,
}

impl Store {
    pub fn load(file: PathBuf) -> Self {
        let data = if file.exists() {
            fs::read_to_string(&file)
                .ok()
                .and_then(|s| serde_json::from_str::<StoreData>(&s).ok())
                .unwrap_or_default()
        } else {
            StoreData::default()
        };
        Self {
            file,
            data: RwLock::new(data),
        }
    }

    pub fn read(&self) -> StoreData {
        self.data.read().unwrap().clone()
    }

    pub fn server(&self, id: &str) -> ApiResult<ServerConfig> {
        self.data
            .read()
            .unwrap()
            .servers
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| ApiError::not_found("server_not_found"))
    }

    pub fn mutate<R>(&self, f: impl FnOnce(&mut StoreData) -> R) -> R {
        let mut guard = self.data.write().unwrap();
        let res = f(&mut guard);
        self.save_locked(&guard);
        res
    }

    pub fn update_server(&self, id: &str, f: impl FnOnce(&mut ServerConfig)) -> ApiResult<ServerConfig> {
        let mut guard = self.data.write().unwrap();
        let s = guard
            .servers
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| ApiError::not_found("server_not_found"))?;
        f(s);
        let cloned = s.clone();
        self.save_locked(&guard);
        Ok(cloned)
    }

    fn save_locked(&self, data: &StoreData) {
        if let Some(parent) = self.file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp = self.file.with_extension("json.tmp");
        if let Ok(json) = serde_json::to_string_pretty(data) {
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &self.file);
            }
        }
    }
}
