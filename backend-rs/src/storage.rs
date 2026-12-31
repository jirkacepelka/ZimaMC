use std::{
    fs,
    path::{Path, PathBuf},
};
use serde::Serialize;
use sysinfo::Disks;

use crate::{
    config::Config,
    error::{ApiError, ApiResult},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageLocation {
    pub path: String,
    pub label: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseEntry {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseResult {
    pub path: String,
    pub parent: Option<String>,
    pub dirs: Vec<BrowseEntry>,
}

pub fn space_of(p: &Path) -> (u64, u64) {
    let disks = Disks::new_with_refreshed_list();
    let mut best: Option<(usize, u64, u64)> = None;
    for d in disks.list() {
        let mp = d.mount_point();
        if p.starts_with(mp) {
            let len = mp.as_os_str().len();
            if best.map(|b| len > b.0).unwrap_or(true) {
                best = Some((len, d.available_space(), d.total_space()));
            }
        }
    }
    best.map(|(_, free, total)| (free, total)).unwrap_or((0, 0))
}

pub fn list_locations(cfg: &Config, extra: &[String]) -> Vec<StorageLocation> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut push = |p: PathBuf, label: String, is_default: bool| {
        let s = p.to_string_lossy().to_string();
        if !seen.insert(s.clone()) {
            return;
        }
        let (free_bytes, total_bytes) = space_of(&p);
        out.push(StorageLocation {
            path: s,
            label,
            free_bytes,
            total_bytes,
            default: is_default,
        });
    };

    push(cfg.data_dir.clone(), "ZimaMC".into(), true);

    #[cfg(unix)]
    {
        if Path::new("/DATA").exists() {
            push(PathBuf::from("/DATA/ZimaMC"), "/DATA".into(), false);
        }
        if let Ok(rd) = fs::read_dir("/media") {
            for e in rd.flatten() {
                if e.path().is_dir() {
                    let name = e.file_name().to_string_lossy().to_string();
                    push(e.path().join("ZimaMC"), name, false);
                }
            }
        }
    }

    #[cfg(windows)]
    {
        let disks = Disks::new_with_refreshed_list();
        for d in disks.list() {
            let mp = d.mount_point().to_path_buf();
            let label = mp.to_string_lossy().to_string();
            push(mp.join("ZimaMC"), label, false);
        }
    }

    for e in extra {
        let p = PathBuf::from(e);
        if p.exists() {
            push(p.clone(), p.to_string_lossy().to_string(), false);
        }
    }
    out
}

pub fn prepare_base(raw: &str) -> ApiResult<String> {
    let p = PathBuf::from(raw.trim());
    if raw.trim().is_empty() || !p.is_absolute() {
        return Err(ApiError::bad_request("invalid_path"));
    }
    if !p.exists() {
        return Err(ApiError::bad_request("folder_not_found").with_param("path", raw.to_string()));
    }
    let target = if p.file_name().and_then(|s| s.to_str()) == Some("ZimaMC") {
        p
    } else {
        p.join("ZimaMC")
    };
    fs::create_dir_all(&target).map_err(|_| {
        ApiError::bad_request("storage_not_writable").with_param("path", target.to_string_lossy().to_string())
    })?;
    Ok(target.to_string_lossy().to_string())
}

pub fn browse(cfg: &Config, raw: Option<&str>) -> ApiResult<BrowseResult> {
    let Some(p_str) = raw.filter(|s| !s.trim().is_empty()) else {
        let mut dirs = Vec::new();
        #[cfg(unix)]
        {
            for root in ["/DATA", "/media"] {
                if Path::new(root).exists() {
                    dirs.push(BrowseEntry { name: root.into(), path: root.into() });
                }
            }
        }
        #[cfg(windows)]
        {
            let disks = Disks::new_with_refreshed_list();
            for d in disks.list() {
                let s = d.mount_point().to_string_lossy().to_string();
                dirs.push(BrowseEntry { name: s.clone(), path: s });
            }
        }
        if dirs.is_empty() {
            let s = cfg.data_dir.to_string_lossy().to_string();
            dirs.push(BrowseEntry { name: s.clone(), path: s });
        }
        return Ok(BrowseResult { path: String::new(), parent: None, dirs });
    };

    let p = PathBuf::from(p_str);
    if !p.exists() || !p.is_dir() {
        return Err(ApiError::bad_request("folder_not_found").with_param("path", p_str.to_string()));
    }
    let mut dirs = Vec::new();
    if let Ok(rd) = fs::read_dir(&p) {
        for e in rd.flatten() {
            if e.path().is_dir() {
                let name = e.file_name().to_string_lossy().to_string();
                if !name.starts_with('.') {
                    dirs.push(BrowseEntry {
                        name,
                        path: e.path().to_string_lossy().to_string(),
                    });
                }
            }
        }
    }
    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    let parent = p.parent().map(|pp| pp.to_string_lossy().to_string());
    Ok(BrowseResult {
        path: p.to_string_lossy().to_string(),
        parent,
        dirs,
    })
}
