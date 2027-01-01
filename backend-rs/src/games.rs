use std::{collections::HashMap, fs, path::Path};
use regex::Regex;
use serde_json::{Value, json};

use crate::{
    config::Config,
    store::{ServerConfig, ServerType},
};

#[derive(Debug, Clone, Copy)]
#[allow(dead_code)]
pub struct GameMeta {
    pub id: &'static str,
    pub default_port: u16,
    pub protocol: &'static str,
    pub port_span: u16,
    pub default_memory_mb: u64,
    pub min_memory_mb: u64,
    pub default_max_players: u32,
    pub supports_native: bool,
    pub supports_rcon: bool,
    pub supports_players: bool,
    overhead_kind: OverheadKind,
}

#[derive(Debug, Clone, Copy)]
enum OverheadKind {
    Fixed(u64),
    Jvm,
}

impl GameMeta {
    pub fn memory_overhead_mb(&self, memory_mb: u64) -> u64 {
        match self.overhead_kind {
            OverheadKind::Fixed(v) => v,
            OverheadKind::Jvm => ((memory_mb as f64 * 0.25).round() as u64).max(512),
        }
    }
}

pub fn game_of(t: ServerType) -> &'static str {
    match t {
        ServerType::Bedrock => "bedrock",
        ServerType::Valheim => "valheim",
        ServerType::Factorio => "factorio",
        ServerType::Palworld => "palworld",
        ServerType::Terraria => "terraria",
        ServerType::Vintagestory => "vintagestory",
        _ => "minecraft",
    }
}

#[allow(dead_code)]
pub fn is_minecraft(t: ServerType) -> bool {
    game_of(t) == "minecraft"
}

#[allow(dead_code)]
pub fn is_java_minecraft(t: ServerType) -> bool {
    is_minecraft(t) && t != ServerType::Pumpkin
}

pub struct ContentKind {
    pub dir: &'static str,
    pub loader: &'static str,
    pub project_type: &'static str,
}

pub fn content_kind(t: ServerType) -> Option<ContentKind> {
    match t {
        ServerType::Paper => Some(ContentKind { dir: "plugins", loader: "paper", project_type: "plugin" }),
        ServerType::Folia => Some(ContentKind { dir: "plugins", loader: "folia", project_type: "plugin" }),
        ServerType::Fabric => Some(ContentKind { dir: "mods", loader: "fabric", project_type: "mod" }),
        ServerType::Forge => Some(ContentKind { dir: "mods", loader: "forge", project_type: "mod" }),
        _ => None,
    }
}

pub fn meta_for(t: ServerType) -> GameMeta {
    match t {
        ServerType::Pumpkin => GameMeta {
            id: "minecraft",
            default_port: 25565,
            protocol: "tcp",
            port_span: 1,
            default_memory_mb: 512,
            min_memory_mb: 256,
            default_max_players: 20,
            supports_native: true,
            supports_rcon: false,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(128),
        },
        ServerType::Valheim => GameMeta {
            id: "valheim",
            default_port: 2456,
            protocol: "udp",
            port_span: 2,
            default_memory_mb: 3072,
            min_memory_mb: 2048,
            default_max_players: 10,
            supports_native: true,
            supports_rcon: false,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(512),
        },
        ServerType::Factorio => GameMeta {
            id: "factorio",
            default_port: 34197,
            protocol: "udp",
            port_span: 1,
            default_memory_mb: 1024,
            min_memory_mb: 512,
            default_max_players: 16,
            supports_native: false,
            supports_rcon: false,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(256),
        },
        ServerType::Palworld => GameMeta {
            id: "palworld",
            default_port: 8211,
            protocol: "udp",
            port_span: 1,
            default_memory_mb: 6144,
            min_memory_mb: 4096,
            default_max_players: 16,
            supports_native: true,
            supports_rcon: true,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(1024),
        },
        ServerType::Terraria => GameMeta {
            id: "terraria",
            default_port: 7777,
            protocol: "tcp",
            port_span: 1,
            default_memory_mb: 1024,
            min_memory_mb: 512,
            default_max_players: 16,
            supports_native: true,
            supports_rcon: false,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(256),
        },
        ServerType::Bedrock => GameMeta {
            id: "bedrock",
            default_port: 19132,
            protocol: "udp",
            port_span: 1,
            default_memory_mb: 1024,
            min_memory_mb: 256,
            default_max_players: 10,
            supports_native: false,
            supports_rcon: false,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(256),
        },
        ServerType::Vintagestory => GameMeta {
            id: "vintagestory",
            default_port: 42420,
            protocol: "tcp",
            port_span: 1,
            default_memory_mb: 2048,
            min_memory_mb: 1024,
            default_max_players: 16,
            supports_native: false,
            supports_rcon: false,
            supports_players: false,
            overhead_kind: OverheadKind::Fixed(512),
        },
        _ => GameMeta {
            id: "minecraft",
            default_port: 25565,
            protocol: "tcp",
            port_span: 1,
            default_memory_mb: 2048,
            min_memory_mb: 512,
            default_max_players: 20,
            supports_native: true,
            supports_rcon: true,
            supports_players: true,
            overhead_kind: OverheadKind::Jvm,
        },
    }
}

pub fn default_game_options(t: ServerType, name: &str) -> HashMap<String, Value> {
    let safe: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .take(24)
        .collect();
    let safe = if safe.is_empty() { "world".to_string() } else { safe };
    let mut m = HashMap::new();
    match t {
        ServerType::Valheim => {
            m.insert("worldName".into(), json!(safe));
            m.insert("password".into(), json!("valheim"));
            m.insert("public".into(), json!(false));
            m.insert("crossplay".into(), json!(true));
            m.insert("bepinex".into(), json!(false));
        }
        ServerType::Factorio => {
            m.insert("saveName".into(), json!(safe));
            m.insert("public".into(), json!(false));
            m.insert("pauseWhenEmpty".into(), json!(true));
        }
        ServerType::Palworld => {
            m.insert("password".into(), json!(""));
            m.insert("adminPassword".into(), json!("admin"));
            m.insert("community".into(), json!(false));
        }
        ServerType::Terraria => {
            m.insert("worldName".into(), json!(safe));
            m.insert("worldSize".into(), json!(2));
            m.insert("difficulty".into(), json!(0));
            m.insert("password".into(), json!(""));
        }
        ServerType::Bedrock => {
            m.insert("levelName".into(), json!(safe));
            m.insert("gamemode".into(), json!("survival"));
            m.insert("difficulty".into(), json!("normal"));
            m.insert("allowCheats".into(), json!(false));
        }
        ServerType::Vintagestory => {
            m.insert("worldName".into(), json!(safe));
            m.insert("password".into(), json!(""));
            m.insert("public".into(), json!(false));
        }
        _ => {}
    }
    m
}

pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let pa: Vec<u32> = a.split('.').map(|n| n.parse().unwrap_or(0)).collect();
    let pb: Vec<u32> = b.split('.').map(|n| n.parse().unwrap_or(0)).collect();
    let len = pa.len().max(pb.len());
    for i in 0..len {
        let va = *pa.get(i).unwrap_or(&0);
        let vb = *pb.get(i).unwrap_or(&0);
        if va != vb {
            return va.cmp(&vb);
        }
    }
    std::cmp::Ordering::Equal
}

pub fn java_tag_for(version: &str) -> &'static str {
    if compare_versions(version, "26").is_ge() {
        "java25"
    } else if compare_versions(version, "1.20.5").is_ge() {
        "java21"
    } else if compare_versions(version, "1.17").is_ge() {
        "java17"
    } else {
        "java8"
    }
}

pub fn write_pumpkin_config(dir: &Path, s: &ServerConfig, listen_port: u16, cfg: &Config) -> std::io::Result<()> {
    let p = &s.properties;
    let cap = |v: &str| {
        let mut c = v.chars();
        match c.next() {
            None => String::new(),
            Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        }
    };
    let motd = if p.motd.is_empty() { &s.name } else { &p.motd };
    let vd = p.view_distance.clamp(2, 32);
    let addr = format!("0.0.0.0:{listen_port}");
    let toml = format!(
        "# Managed by ZimaMC for Pumpkin (Rust Minecraft server)\n\
server_address = {}\n\
seed = \"\"\n\
max_players = {}\n\
view_distance = {}\n\
simulation_distance = {}\n\
default_difficulty = {}\n\
default_gamemode = {}\n\
allow_chat_reports = false\n\
white_list = {}\n\
online_mode = {}\n\
motd = {}\n\
use_console = true\n\
\n\
[networking.java]\n\
address = {}\n\
motd = {}\n\
\n\
[pvp]\n\
enabled = {}\n",
        json!(addr),
        p.max_players,
        vd,
        vd,
        json!(cap(&p.difficulty)),
        json!(cap(&p.gamemode)),
        p.whitelist,
        p.online_mode,
        json!(motd),
        json!(addr),
        json!(motd),
        p.pvp
    );
    fs::create_dir_all(dir)?;
    let file = dir.join("configuration.toml");
    fs::write(&file, toml)?;
    crate::files::chown_for_server(dir, cfg);
    crate::files::chown_for_server(&file, cfg);
    crate::files::chown_for_server(&dir.join("world"), cfg);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o775));
    }
    Ok(())
}

#[allow(dead_code)]
pub struct DockerContainerSpec {
    pub image: String,
    pub user: Option<String>,
    pub env: Vec<String>,
    pub binds: Vec<String>,
    pub exposed_ports: Vec<String>,
    pub port_bindings: HashMap<String, Vec<String>>,
    pub cap_add: Vec<String>,
    pub stop_timeout: i64,
}

fn opt_str(opts: &HashMap<String, Value>, k: &str, def: &str) -> String {
    opts.get(k)
        .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| def.to_string())
}

fn opt_bool(opts: &HashMap<String, Value>, k: &str, def: bool) -> bool {
    opts.get(k).and_then(|v| v.as_bool()).unwrap_or(def)
}

pub fn docker_spec(s: &ServerConfig, cfg: &Config) -> DockerContainerSpec {
    let dir = cfg.server_dir(&s.id, s.storage.as_deref());
    let host_dir = cfg.to_host_path(&dir);
    let host_str = host_dir.to_string_lossy().to_string();

    let mut exposed_ports = Vec::new();
    let mut port_bindings: HashMap<String, Vec<String>> = HashMap::new();
    let mut add_port = |container: u16, host: u16, proto: &str| {
        let key = format!("{container}/{proto}");
        exposed_ports.push(key.clone());
        port_bindings.insert(key, vec![host.to_string()]);
    };

    if let Some(extras) = &s.extra_ports {
        for p in extras {
            add_port(p.container_port, p.host_port, &p.protocol);
        }
    }

    let mut env_map: HashMap<String, String> = HashMap::new();
    if let Some(extra) = &s.advanced.extra_env {
        let valid = Regex::new(r"^[A-Z_][A-Z0-9_]*$").unwrap();
        for (k, v) in extra {
            if valid.is_match(k) {
                env_map.insert(k.clone(), v.clone());
            }
        }
    }

    let mut opts = default_game_options(s.server_type, &s.name);
    if let Some(custom) = &s.game_options {
        for (k, v) in custom {
            opts.insert(k.clone(), v.clone());
        }
    }

    let mut user = None;
    let mut cap_add = Vec::new();
    let mut binds = Vec::new();
    let image: String;
    let stop_timeout: i64;

    match s.server_type {
        ServerType::Pumpkin => {
            image = s
                .advanced
                .java_image_tag
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(|t| format!("ghcr.io/pumpkin-mc/pumpkin:{t}"))
                .unwrap_or_else(|| cfg.pumpkin_image.clone());
            user = Some(format!("{}:{}", cfg.mc_uid, cfg.mc_gid));
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}:/pumpkin"));
            add_port(25565, s.port, "tcp");
            stop_timeout = 30;
        }
        ServerType::Valheim => {
            image = cfg.valheim_image.clone();
            let pass = opt_str(&opts, "password", "valheim");
            let safe_pass = if pass.len() >= 5 {
                pass
            } else {
                format!("{pass}12345").chars().take(5).collect()
            };
            env_map.insert("SERVER_NAME".into(), s.name.clone());
            env_map.insert("WORLD_NAME".into(), opt_str(&opts, "worldName", "Dedicated"));
            env_map.insert("SERVER_PASS".into(), safe_pass);
            env_map.insert("SERVER_PORT".into(), s.port.to_string());
            env_map.insert("SERVER_PUBLIC".into(), if opt_bool(&opts, "public", false) { "true" } else { "false" }.into());
            env_map.insert("BEPINEX".into(), if opt_bool(&opts, "bepinex", false) { "true" } else { "false" }.into());
            if opt_bool(&opts, "crossplay", true) {
                env_map.insert("SERVER_ARGS".into(), "-crossplay".into());
            }
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}/config:/config"));
            binds.push(format!("{host_str}/data:/opt/valheim"));
            add_port(s.port, s.port, "udp");
            add_port(s.port + 1, s.port + 1, "udp");
            cap_add.push("SYS_NICE".into());
            stop_timeout = 120;
        }
        ServerType::Factorio => {
            image = cfg.factorio_image.clone();
            env_map.insert("PORT".into(), "34197".into());
            env_map.insert("SAVE_NAME".into(), opt_str(&opts, "saveName", "world"));
            env_map.insert("GENERATE_NEW_SAVE".into(), "true".into());
            env_map.insert("LOAD_LATEST_SAVE".into(), "true".into());
            env_map.insert("UPDATE_MODS_ON_START".into(), "true".into());
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}:/factorio"));
            add_port(34197, s.port, "udp");
            stop_timeout = 60;
        }
        ServerType::Palworld => {
            image = cfg.palworld_image.clone();
            env_map.insert("PUID".into(), cfg.mc_uid.to_string());
            env_map.insert("PGID".into(), cfg.mc_gid.to_string());
            env_map.insert("PORT".into(), "8211".into());
            env_map.insert("PLAYERS".into(), s.properties.max_players.max(1).to_string());
            env_map.insert("SERVER_NAME".into(), s.name.clone());
            env_map.insert(
                "SERVER_DESCRIPTION".into(),
                s.note.clone().unwrap_or_else(|| s.properties.motd.clone()),
            );
            env_map.insert("SERVER_PASSWORD".into(), opt_str(&opts, "password", ""));
            env_map.insert("ADMIN_PASSWORD".into(), opt_str(&opts, "adminPassword", "admin"));
            env_map.insert("COMMUNITY".into(), if opt_bool(&opts, "community", false) { "true" } else { "false" }.into());
            env_map.insert("MULTITHREADING".into(), "true".into());
            env_map.insert("RCON_ENABLED".into(), "true".into());
            env_map.insert("RCON_PORT".into(), "25575".into());
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}:/palworld"));
            add_port(8211, s.port, "udp");
            stop_timeout = 90;
        }
        ServerType::Terraria => {
            image = cfg.terraria_image.clone();
            let world = opt_str(&opts, "worldName", "world");
            env_map.insert("WORLD_FILENAME".into(), format!("{world}.wld"));
            env_map.insert("WORLD_NAME".into(), world);
            env_map.insert("AUTOCREATE".into(), opt_str(&opts, "worldSize", "2"));
            env_map.insert("DIFFICULTY".into(), opt_str(&opts, "difficulty", "0"));
            env_map.insert("MAXPLAYERS".into(), s.properties.max_players.max(1).to_string());
            let pass = opt_str(&opts, "password", "");
            if !pass.is_empty() {
                env_map.insert("PASSWORD".into(), pass);
            }
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}:/root/.local/share/Terraria/Worlds"));
            add_port(7777, s.port, "tcp");
            stop_timeout = 60;
        }
        ServerType::Bedrock => {
            image = cfg.bedrock_image.clone();
            env_map.insert("EULA".into(), "TRUE".into());
            env_map.insert("SERVER_NAME".into(), s.name.clone());
            env_map.insert("LEVEL_NAME".into(), opt_str(&opts, "levelName", "Bedrock level"));
            env_map.insert("GAMEMODE".into(), opt_str(&opts, "gamemode", &s.properties.gamemode));
            env_map.insert("DIFFICULTY".into(), opt_str(&opts, "difficulty", &s.properties.difficulty));
            env_map.insert("MAX_PLAYERS".into(), s.properties.max_players.max(1).to_string());
            env_map.insert("ONLINE_MODE".into(), s.properties.online_mode.to_string());
            env_map.insert("ALLOW_CHEATS".into(), if opt_bool(&opts, "allowCheats", false) { "true" } else { "false" }.into());
            env_map.insert("SERVER_PORT".into(), "19132".into());
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}:/data"));
            add_port(19132, s.port, "udp");
            stop_timeout = 60;
        }
        ServerType::Vintagestory => {
            image = cfg.vintagestory_image.clone();
            env_map.insert("VS_DATA_PATH".into(), "/gamedata".into());
            env_map.insert("VS_SERVER_NAME".into(), s.name.clone());
            env_map.insert("VS_WORLD_NAME".into(), opt_str(&opts, "worldName", "world"));
            env_map.insert("VS_MAX_CLIENTS".into(), s.properties.max_players.max(1).to_string());
            let pass = opt_str(&opts, "password", "");
            if !pass.is_empty() {
                env_map.insert("VS_PASSWORD".into(), pass);
            }
            env_map.entry("TZ".into()).or_insert_with(|| cfg.tz.clone());
            binds.push(format!("{host_str}:/gamedata"));
            add_port(42420, s.port, "tcp");
            add_port(42420, s.port, "udp");
            stop_timeout = 60;
        }
        _ => {
            let tag = s
                .advanced
                .java_image_tag
                .as_deref()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| java_tag_for(&s.version));
            image = format!("{}:{tag}", cfg.mc_image);
            let p = &s.properties;
            env_map.insert("EULA".into(), "TRUE".into());
            env_map.insert("TYPE".into(), s.server_type.as_str().into());
            env_map.insert("VERSION".into(), s.version.clone());
            env_map.insert("MEMORY".into(), format!("{}M", s.memory_mb));
            env_map.insert("UID".into(), cfg.mc_uid.to_string());
            env_map.insert("GID".into(), cfg.mc_gid.to_string());
            env_map.insert("TZ".into(), cfg.tz.clone());
            env_map.insert("ENABLE_RCON".into(), "true".into());
            env_map.insert("MOTD".into(), p.motd.clone());
            env_map.insert("MAX_PLAYERS".into(), p.max_players.to_string());
            env_map.insert("DIFFICULTY".into(), p.difficulty.clone());
            env_map.insert("MODE".into(), p.gamemode.clone());
            env_map.insert("PVP".into(), p.pvp.to_string());
            env_map.insert("ONLINE_MODE".into(), p.online_mode.to_string());
            env_map.insert("ENABLE_WHITELIST".into(), p.whitelist.to_string());
            env_map.insert("VIEW_DISTANCE".into(), p.view_distance.to_string());
            env_map.insert("STOP_SERVER_ANNOUNCE_DELAY".into(), "5".into());
            if matches!(s.server_type, ServerType::Paper | ServerType::Folia) {
                env_map.insert("USE_AIKAR_FLAGS".into(), "true".into());
            }
            if let Some(flags) = &s.advanced.jvm_flags {
                if !flags.trim().is_empty() {
                    env_map.insert("JVM_OPTS".into(), flags.trim().into());
                }
            }
            binds.push(format!("{host_str}:/data"));
            add_port(25565, s.port, "tcp");
            stop_timeout = 90;
        }
    }

    let env = env_map.into_iter().map(|(k, v)| format!("{k}={v}")).collect();
    DockerContainerSpec {
        image,
        user,
        env,
        binds,
        exposed_ports,
        port_bindings,
        cap_add,
        stop_timeout,
    }
}

pub fn prepare_server_dir(s: &ServerConfig, cfg: &Config) -> std::io::Result<()> {
    let dir = cfg.server_dir(&s.id, s.storage.as_deref());
    match s.server_type {
        ServerType::Pumpkin => write_pumpkin_config(&dir, s, 25565, cfg),
        ServerType::Valheim => {
            fs::create_dir_all(dir.join("config"))?;
            fs::create_dir_all(dir.join("data"))?;
            Ok(())
        }
        ServerType::Factorio => {
            fs::create_dir_all(&dir)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o777));
            }
            Ok(())
        }
        _ => fs::create_dir_all(&dir),
    }
}

pub fn plain_text(s: &str) -> String {
    let ansi = Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").unwrap();
    let hex = Regex::new(r"(?i)§x(§[0-9a-f]){6}").unwrap();
    let mc = Regex::new(r"(?i)§[0-9a-fk-orx]").unwrap();
    let r = ansi.replace_all(s, "");
    let r = hex.replace_all(&r, "");
    let r = mc.replace_all(&r, "");
    r.trim().to_string()
}

pub fn parse_player_list(out: &str) -> Option<(u32, u32, Vec<String>)> {
    let re = Regex::new(r"(?i)There are (\d+) (?:of a max of|out of maximum|/) ?(\d+) players online:?\s*(.*)").ok()?;
    let cap = re.captures(out)?;
    let online: u32 = cap.get(1)?.as_str().parse().ok()?;
    let max: u32 = cap.get(2)?.as_str().parse().ok()?;
    let names = cap
        .get(3)
        .map(|m| {
            m.as_str()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Some((online, max, names))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{AdvancedConfig, BackupConfig, Properties};

    #[test]
    fn pumpkin_and_valheim_specs_match_ts() {
        let cfg = Config::from_env();
        assert!(meta_for(ServerType::Pumpkin).supports_native);
        assert!(meta_for(ServerType::Valheim).supports_native);
        assert!(!meta_for(ServerType::Factorio).supports_native);
        assert_eq!(meta_for(ServerType::Valheim).port_span, 2);

        let s = ServerConfig {
            id: "abc123".into(),
            name: "RustMC".into(),
            server_type: ServerType::Pumpkin,
            version: "latest".into(),
            memory_mb: 512,
            cpus: 2.0,
            port: 25570,
            properties: Properties::default_for("RustMC", 20),
            advanced: AdvancedConfig::default(),
            auto_start: true,
            projects: vec![],
            backup: BackupConfig::default(),
            domain: None,
            tunnel: None,
            extra_ports: None,
            storage: None,
            pregen: None,
            note: None,
            accent: None,
            game_options: None,
            auto_sleep: None,
            auto_restart: None,
            crossplay: false,
            created_at: "2026-01-01T00:00:00Z".into(),
        };
        let spec = docker_spec(&s, &cfg);
        assert!(spec.image.contains("pumpkin"));
        assert!(spec.user.is_some());
        assert_eq!(spec.port_bindings.get("25565/tcp"), Some(&vec!["25570".to_string()]));
    }
}
