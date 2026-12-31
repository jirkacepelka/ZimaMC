use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use chrono::{DateTime, Utc};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::Serialize;

use crate::{
    config::Config,
    error::{ApiError, ApiResult},
};

const MAX_EDIT_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub modified: String,
}

pub fn safe_join(root: &Path, rel: &str) -> ApiResult<PathBuf> {
    let mut target = root.to_path_buf();
    for comp in Path::new(rel.replace('\\', "/").trim_start_matches('/')).components() {
        match comp {
            Component::Normal(p) => target.push(p),
            Component::CurDir => {}
            _ => return Err(ApiError::bad_request("invalid_path")),
        }
    }
    if !target.starts_with(root) {
        return Err(ApiError::bad_request("invalid_path"));
    }
    Ok(target)
}

pub fn chown_for_server(_p: &Path, _cfg: &Config) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::chown;
        let _ = chown(_p, Some(_cfg.mc_uid), Some(_cfg.mc_gid));
    }
}

pub fn list_dir(root: &Path, rel: &str) -> ApiResult<Vec<FileEntry>> {
    let dir = safe_join(root, rel)?;
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let Ok(e) = entry else { continue };
        let Ok(meta) = e.metadata() else { continue };
        let modified: DateTime<Utc> = meta
            .modified()
            .map(DateTime::<Utc>::from)
            .unwrap_or_else(|_| Utc::now());
        entries.push(FileEntry {
            name: e.file_name().to_string_lossy().to_string(),
            dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified: modified.to_rfc3339(),
        });
    }
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

pub fn read_text(root: &Path, rel: &str) -> ApiResult<String> {
    let p = safe_join(root, rel)?;
    let meta = fs::metadata(&p)?;
    if meta.is_dir() {
        return Err(ApiError::bad_request("is_directory"));
    }
    if meta.len() > MAX_EDIT_BYTES {
        return Err(ApiError::bad_request("file_too_large"));
    }
    let bytes = fs::read(&p)?;
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return Err(ApiError::bad_request("binary_file"));
    }
    String::from_utf8(bytes).map_err(|_| ApiError::bad_request("binary_file"))
}

pub fn write_text(root: &Path, rel: &str, content: &str, cfg: &Config) -> ApiResult<()> {
    let p = safe_join(root, rel)?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&p, content)?;
    chown_for_server(&p, cfg);
    Ok(())
}

pub fn mkdir(root: &Path, rel: &str, cfg: &Config) -> ApiResult<()> {
    let p = safe_join(root, rel)?;
    fs::create_dir_all(&p)?;
    chown_for_server(&p, cfg);
    Ok(())
}

pub fn rename(root: &Path, from: &str, to: &str) -> ApiResult<()> {
    let a = safe_join(root, from)?;
    let b = safe_join(root, to)?;
    fs::rename(a, b)?;
    Ok(())
}

pub fn remove(root: &Path, rel: &str) -> ApiResult<()> {
    let p = safe_join(root, rel)?;
    if p == root {
        return Err(ApiError::bad_request("invalid_path"));
    }
    if p.is_dir() {
        fs::remove_dir_all(p)?;
    } else if p.exists() {
        fs::remove_file(p)?;
    }
    Ok(())
}

pub fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    for entry in rd.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            total += dir_size(&entry.path());
        } else {
            total += meta.len();
        }
    }
    total
}

pub fn extract_zip_smart(zip_path: &Path, dest: &Path, force_flat: bool) -> ApiResult<()> {
    let file = File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| ApiError::bad_request("invalid_archive"))?;
    let strip_first = if force_flat {
        false
    } else {
        let mut tops = HashSet::new();
        let mut has_root_file = false;
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                let norm = entry.name().replace('\\', "/");
                let norm = norm.trim_start_matches('/');
                if norm.is_empty() || norm.starts_with("__MACOSX/") {
                    continue;
                }
                let parts: Vec<&str> = norm.split('/').collect();
                if parts.len() == 1 && !norm.ends_with('/') {
                    has_root_file = true;
                    break;
                }
                tops.insert(parts[0].to_string());
            }
        }
        !has_root_file && tops.len() == 1
    };

    fs::create_dir_all(dest)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|_| ApiError::bad_request("invalid_archive"))?;
        let norm = entry.name().replace('\\', "/");
        let norm = norm.trim_start_matches('/');
        if norm.is_empty() || norm.starts_with("__MACOSX/") {
            continue;
        }
        let rel = if strip_first {
            match norm.split_once('/') {
                Some((_, rest)) if !rest.is_empty() => rest,
                _ => continue,
            }
        } else {
            norm
        };
        let out_path = safe_join(dest, rel)?;
        if entry.is_dir() || norm.ends_with('/') {
            fs::create_dir_all(&out_path)?;
        } else {
            if let Some(p) = out_path.parent() {
                fs::create_dir_all(p)?;
            }
            let mut out = File::create(&out_path)?;
            io::copy(&mut entry, &mut out)?;
        }
    }
    Ok(())
}

pub fn extract_tar_gz_smart(tar_path: &Path, dest: &Path) -> ApiResult<()> {
    let mut tops = HashSet::new();
    let mut has_root_file = false;
    {
        let file = File::open(tar_path)?;
        let mut archive = tar::Archive::new(GzDecoder::new(file));
        for entry in archive.entries().map_err(|_| ApiError::bad_request("invalid_archive"))? {
            let Ok(e) = entry else { continue };
            let Ok(p) = e.path() else { continue };
            let norm = p.to_string_lossy().replace('\\', "/");
            let norm = norm.trim_start_matches("./").trim_start_matches('/');
            if norm.is_empty() || norm == "." {
                continue;
            }
            let parts: Vec<&str> = norm.split('/').collect();
            if parts.len() == 1 && !e.header().entry_type().is_dir() {
                has_root_file = true;
                break;
            }
            tops.insert(parts[0].to_string());
        }
    }
    let strip_first = !has_root_file && tops.len() == 1;
    fs::create_dir_all(dest)?;

    let file = File::open(tar_path)?;
    let mut archive = tar::Archive::new(GzDecoder::new(file));
    for entry in archive.entries().map_err(|_| ApiError::bad_request("invalid_archive"))? {
        let mut e = entry.map_err(|_| ApiError::bad_request("invalid_archive"))?;
        let p = e.path().map_err(|_| ApiError::bad_request("invalid_archive"))?.to_path_buf();
        let norm = p.to_string_lossy().replace('\\', "/");
        let norm = norm.trim_start_matches("./").trim_start_matches('/').to_string();
        if norm.is_empty() || norm == "." {
            continue;
        }
        let rel = if strip_first {
            match norm.split_once('/') {
                Some((_, rest)) if !rest.is_empty() => rest.to_string(),
                _ => continue,
            }
        } else {
            norm
        };
        let out_path = safe_join(dest, &rel)?;
        if e.header().entry_type().is_dir() {
            fs::create_dir_all(&out_path)?;
        } else if e.header().entry_type().is_file() {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&out_path)?;
            let mut buf = Vec::new();
            e.read_to_end(&mut buf)?;
            io::Write::write_all(&mut out, &buf)?;
        }
    }
    Ok(())
}

pub fn pack_dir_tar_gz(dir: &Path) -> ApiResult<Vec<u8>> {
    if !dir.exists() || !dir.is_dir() {
        return Err(ApiError::not_found("not_found"));
    }
    let entries: Vec<_> = fs::read_dir(dir)?.flatten().collect();
    if entries.is_empty() {
        return Err(ApiError::bad_request("empty_folder"));
    }
    let mut buf = Vec::new();
    {
        let enc = GzEncoder::new(&mut buf, Compression::fast());
        let mut builder = tar::Builder::new(enc);
        for entry in entries {
            let name = entry.file_name();
            if name == ".manifest.json" {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                builder.append_dir_all(&name, &path)?;
            } else if path.is_file() {
                builder.append_path_with_name(&path, &name)?;
            }
        }
        builder.finish()?;
    }
    Ok(buf)
}
