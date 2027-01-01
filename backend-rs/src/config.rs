use std::{
    env,
    path::{Path, PathBuf},
};

pub const VERSION: &str = "0.14.0";
pub const CONTAINER_PREFIX: &str = "zimamc-";

#[derive(Clone, Debug)]
pub struct Config {
    pub data_dir: PathBuf,
    pub host_data_dir: PathBuf,
    pub servers_dir: PathBuf,
    pub backups_dir: PathBuf,
    pub store_file: PathBuf,
    pub sessions_file: PathBuf,
    pub static_dir: PathBuf,
    pub port: u16,
    pub host: String,
    pub mc_image: String,
    pub pumpkin_image: String,
    pub valheim_image: String,
    pub factorio_image: String,
    pub palworld_image: String,
    pub terraria_image: String,
    pub bedrock_image: String,
    pub vintagestory_image: String,
    pub playit_image: String,
    pub mc_uid: u32,
    pub mc_gid: u32,
    pub tz: String,
    pub is_windows: bool,
}

impl Config {
    pub fn from_env() -> Self {
        let is_windows = cfg!(windows);
        let data_dir = env::var("DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                if is_windows {
                    env::var("APPDATA")
                        .map(|a| PathBuf::from(a).join("ZimaMC"))
                        .unwrap_or_else(|_| PathBuf::from("./data"))
                } else {
                    PathBuf::from("./data")
                }
            });
        let data_dir = if data_dir.is_absolute() {
            data_dir
        } else {
            env::current_dir().unwrap_or_default().join(data_dir)
        };
        let host_data_dir = env::var("HOST_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| data_dir.clone());
        let port = env::var("PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(8765);
        let host = env::var("HOST").unwrap_or_else(|_| {
            if is_windows {
                "127.0.0.1".to_string()
            } else {
                "0.0.0.0".to_string()
            }
        });
        let static_dir = env::var("STATIC_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                let cwd = env::current_dir().unwrap_or_default();
                let candidate = cwd.join("frontend").join("dist");
                if candidate.exists() {
                    candidate
                } else {
                    cwd.join("..").join("frontend").join("dist")
                }
            });

        Self {
            servers_dir: data_dir.join("servers"),
            backups_dir: data_dir.join("backups"),
            store_file: data_dir.join("zimamc.json"),
            sessions_file: data_dir.join("sessions.json"),
            data_dir,
            host_data_dir,
            static_dir,
            port,
            host,
            mc_image: env::var("MC_IMAGE").unwrap_or_else(|_| "itzg/minecraft-server".into()),
            pumpkin_image: env::var("PUMPKIN_IMAGE")
                .unwrap_or_else(|_| "ghcr.io/pumpkin-mc/pumpkin:latest".into()),
            valheim_image: env::var("VALHEIM_IMAGE")
                .unwrap_or_else(|_| "lloesche/valheim-server:latest".into()),
            factorio_image: env::var("FACTORIO_IMAGE")
                .unwrap_or_else(|_| "factoriotools/factorio:stable".into()),
            palworld_image: env::var("PALWORLD_IMAGE")
                .unwrap_or_else(|_| "thijsvanloef/palworld-server-docker:latest".into()),
            terraria_image: env::var("TERRARIA_IMAGE")
                .unwrap_or_else(|_| "ryshe/terraria:latest".into()),
            bedrock_image: env::var("BEDROCK_IMAGE")
                .unwrap_or_else(|_| "itzg/minecraft-bedrock-server:latest".into()),
            vintagestory_image: env::var("VINTAGESTORY_IMAGE")
                .unwrap_or_else(|_| "devidian/vintagestory:latest".into()),
            playit_image: env::var("PLAYIT_IMAGE")
                .unwrap_or_else(|_| "ghcr.io/playit-cloud/playit-agent:0.16".into()),
            mc_uid: env::var("MC_UID").ok().and_then(|s| s.parse().ok()).unwrap_or(1000),
            mc_gid: env::var("MC_GID").ok().and_then(|s| s.parse().ok()).unwrap_or(1000),
            tz: env::var("TZ").unwrap_or_else(|_| "UTC".into()),
            is_windows,
        }
    }

    pub fn to_host_path(&self, p: &Path) -> PathBuf {
        if let Ok(rel) = p.strip_prefix(&self.data_dir) {
            if rel.as_os_str().is_empty() {
                return self.host_data_dir.clone();
            }
            return self.host_data_dir.join(rel);
        }
        p.to_path_buf()
    }

    pub fn server_dir(&self, id: &str, storage: Option<&str>) -> PathBuf {
        match storage {
            Some(base) if !base.is_empty() => PathBuf::from(base).join("servers").join(id),
            _ => self.servers_dir.join(id),
        }
    }

    pub fn backups_dir_for(&self, id: &str, backups_storage: Option<&str>) -> PathBuf {
        match backups_storage {
            Some(base) if !base.is_empty() => PathBuf::from(base).join("backups").join(id),
            _ => self.backups_dir.join(id),
        }
    }
}
