use std::{
    collections::HashSet,
    fs::{self, File},
    path::PathBuf,
    sync::{Arc, RwLock},
};
use chrono::{DateTime, Utc};
use flate2::{Compression, write::GzEncoder};
use serde::Serialize;

use crate::{
    config::Config,
    error::{ApiError, ApiResult},
    files::{dir_size, extract_tar_gz_smart, pack_dir_tar_gz, safe_join},
    store::{ServerConfig, Store},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupItem {
    pub file: String,
    pub size: u64,
    pub created_at: String,
    pub automatic: bool,
    pub mode: String,
}

pub struct Backups {
    cfg: Config,
    store: Arc<Store>,
    running: RwLock<HashSet<String>>,
}

impl Backups {
    pub fn new(cfg: Config, store: Arc<Store>) -> Self {
        Self {
            cfg,
            store,
            running: RwLock::new(HashSet::new()),
        }
    }

    pub fn is_running(&self, id: &str) -> bool {
        self.running.read().unwrap().contains(id)
    }

    fn dir_of(&self, id: &str) -> PathBuf {
        let storage = self.store.read().settings.backups_storage;
        self.cfg.backups_dir_for(id, storage.as_deref())
    }

    pub fn path_of(&self, id: &str, file: &str) -> ApiResult<PathBuf> {
        let dir = self.dir_of(id);
        let base = std::path::Path::new(file)
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| ApiError::bad_request("invalid_path"))?;
        safe_join(&dir, base)
    }

    pub fn list(&self, id: &str) -> Vec<BackupItem> {
        let dir = self.dir_of(id);
        let Ok(rd) = fs::read_dir(&dir) else { return vec![] };
        let mut items = Vec::new();
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(meta) = entry.metadata() else { continue };
            let is_dir = meta.is_dir();
            if !is_dir && !name.ends_with(".tar.gz") {
                continue;
            }
            let size = if is_dir { dir_size(&entry.path()) } else { meta.len() };
            let created: DateTime<Utc> = meta
                .modified()
                .map(DateTime::<Utc>::from)
                .unwrap_or_else(|_| Utc::now());
            items.push(BackupItem {
                automatic: name.starts_with("auto-"),
                mode: if is_dir { "incremental".into() } else { "full".into() },
                file: name,
                size,
                created_at: created.to_rfc3339(),
            });
        }
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items
    }

    pub fn usage(&self, id: &str) -> u64 {
        dir_size(&self.dir_of(id))
    }

    pub fn create(&self, s: &ServerConfig, automatic: bool) -> ApiResult<String> {
        {
            let mut guard = self.running.write().unwrap();
            if !guard.insert(s.id.clone()) {
                return Err(ApiError::conflict("backup_in_progress"));
            }
        }
        let res = self.create_inner(s, automatic);
        self.running.write().unwrap().remove(&s.id);
        res
    }

    fn create_inner(&self, s: &ServerConfig, automatic: bool) -> ApiResult<String> {
        let src = self.cfg.server_dir(&s.id, s.storage.as_deref());
        let bdir = self.dir_of(&s.id);
        fs::create_dir_all(&bdir)?;
        let stamp = Utc::now().format("%Y-%m-%d_%H-%M-%S").to_string();
        let prefix = if automatic { "auto" } else { "manual" };
        let file_name = format!("{prefix}-{stamp}.tar.gz");
        let dest = bdir.join(&file_name);

        let f = File::create(&dest)?;
        let enc = GzEncoder::new(f, Compression::fast());
        let mut builder = tar::Builder::new(enc);
        if src.exists() {
            for entry in fs::read_dir(&src)?.flatten() {
                let name = entry.file_name();
                let path = entry.path();
                if path.is_dir() {
                    let _ = builder.append_dir_all(&name, &path);
                } else if path.is_file() {
                    let _ = builder.append_path_with_name(&path, &name);
                }
            }
        }
        builder.finish()?;

        let _ = self.store.update_server(&s.id, |x| {
            x.backup.last_at = Some(Utc::now().to_rfc3339());
        });

        if automatic && s.backup.keep > 0 {
            let autos: Vec<_> = self
                .list(&s.id)
                .into_iter()
                .filter(|b| b.automatic)
                .collect();
            for old in autos.into_iter().skip(s.backup.keep as usize) {
                let _ = self.remove(&s.id, &old.file);
            }
        }
        Ok(file_name)
    }

    pub fn restore(&self, s: &ServerConfig, file: &str) -> ApiResult<()> {
        let p = self.path_of(&s.id, file)?;
        if !p.exists() {
            return Err(ApiError::not_found("backup_not_found"));
        }
        let dest = self.cfg.server_dir(&s.id, s.storage.as_deref());
        if dest.exists() {
            for entry in fs::read_dir(&dest)?.flatten() {
                let ep = entry.path();
                if ep.is_dir() {
                    let _ = fs::remove_dir_all(ep);
                } else {
                    let _ = fs::remove_file(ep);
                }
            }
        }
        fs::create_dir_all(&dest)?;
        if p.is_dir() {
            copy_dir_all(&p, &dest)?;
        } else {
            extract_tar_gz_smart(&p, &dest)?;
        }
        Ok(())
    }

    pub fn remove(&self, id: &str, file: &str) -> ApiResult<()> {
        let p = self.path_of(id, file)?;
        if p.is_dir() {
            fs::remove_dir_all(p)?;
        } else if p.exists() {
            fs::remove_file(p)?;
        }
        Ok(())
    }

    pub fn download_bytes(&self, id: &str, file: &str) -> ApiResult<(String, Vec<u8>)> {
        let p = self.path_of(id, file)?;
        if !p.exists() {
            return Err(ApiError::not_found("backup_not_found"));
        }
        let base = p.file_name().unwrap().to_string_lossy().to_string();
        if p.is_dir() {
            Ok((format!("{base}.tar.gz"), pack_dir_tar_gz(&p)?))
        } else {
            Ok((base, fs::read(&p)?))
        }
    }
}

fn copy_dir_all(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)?.flatten() {
        let name = entry.file_name();
        if name == ".manifest.json" {
            continue;
        }
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_all(&entry.path(), &dst.join(name))?;
        } else if ty.is_file() {
            fs::copy(entry.path(), dst.join(name))?;
        }
    }
    Ok(())
}
