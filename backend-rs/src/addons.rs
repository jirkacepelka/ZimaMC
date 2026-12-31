use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::RwLock,
    time::{Duration, Instant},
};
use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use url::Url;

use crate::{
    config::Config,
    error::{ApiError, ApiResult},
    files::{chown_for_server, extract_zip_smart, list_dir, remove, safe_join},
    store::{ServerConfig, ServerType},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonSpec {
    pub dir: String,
    pub extensions: Vec<String>,
    pub source_name: String,
    pub source_url: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonItem {
    pub id: String,
    pub title: String,
    pub author: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloads: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub homepage_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
}

pub fn addon_spec(t: ServerType) -> Option<AddonSpec> {
    match t {
        ServerType::Pumpkin => Some(AddonSpec {
            dir: "plugins".into(),
            extensions: vec![".wasm".into()],
            source_name: "Pumpkin Market / GitHub".into(),
            source_url: "https://market.pumpkinmc.org".into(),
            kind: "plugins".into(),
        }),
        ServerType::Valheim => Some(AddonSpec {
            dir: "config/bepinex/plugins".into(),
            extensions: vec![".dll".into(), ".zip".into()],
            source_name: "Thunderstore".into(),
            source_url: "https://thunderstore.io/c/valheim/".into(),
            kind: "mods".into(),
        }),
        ServerType::Terraria => Some(AddonSpec {
            dir: "ServerPlugins".into(),
            extensions: vec![".dll".into(), ".zip".into()],
            source_name: "GitHub (TShock)".into(),
            source_url: "https://github.com/topics/tshock-plugin".into(),
            kind: "plugins".into(),
        }),
        ServerType::Factorio => Some(AddonSpec {
            dir: "mods".into(),
            extensions: vec![".zip".into()],
            source_name: "Factorio Mod Portal".into(),
            source_url: "https://mods.factorio.com".into(),
            kind: "mods".into(),
        }),
        _ => None,
    }
}

pub struct Addons {
    client: Client,
    cfg: Config,
    thunderstore: RwLock<Option<(Instant, Vec<AddonItem>)>>,
    gh_cache: RwLock<HashMap<String, (Instant, Vec<AddonItem>)>>,
}

impl Addons {
    pub fn new(client: Client, cfg: Config) -> Self {
        Self {
            client,
            cfg,
            thunderstore: RwLock::new(None),
            gh_cache: RwLock::new(HashMap::new()),
        }
    }

    pub fn addons_dir(&self, s: &ServerConfig) -> ApiResult<PathBuf> {
        let spec = addon_spec(s.server_type).ok_or_else(|| ApiError::bad_request("bad_request"))?;
        Ok(self.cfg.server_dir(&s.id, s.storage.as_deref()).join(spec.dir))
    }

    pub fn list_installed(&self, s: &ServerConfig) -> ApiResult<Vec<crate::files::FileEntry>> {
        let dir = self.addons_dir(s)?;
        fs::create_dir_all(&dir)?;
        let entries = list_dir(&dir, "")?;
        Ok(entries
            .into_iter()
            .filter(|e| !e.dir || s.server_type == ServerType::Valheim)
            .collect())
    }

    pub fn remove_installed(&self, s: &ServerConfig, file: &str) -> ApiResult<()> {
        let dir = self.addons_dir(s)?;
        let base = Path::new(file)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| ApiError::bad_request("invalid_path"))?;
        remove(&dir, base)
    }

    pub async fn install_from_url(&self, s: &ServerConfig, raw_url: &str, preferred: Option<&str>) -> ApiResult<String> {
        let spec = addon_spec(s.server_type).ok_or_else(|| ApiError::bad_request("bad_request"))?;
        let parsed = Url::parse(raw_url.trim()).map_err(|_| ApiError::bad_request("invalid_url"))?;
        if parsed.scheme() != "https" {
            return Err(ApiError::bad_request("invalid_url"));
        }
        let dir = self.addons_dir(s)?;
        fs::create_dir_all(&dir)?;

        let bytes = self
            .client
            .get(parsed.as_str())
            .header("User-Agent", "ZimaMC/0.12")
            .send()
            .await?
            .error_for_status()
            .map_err(|_| ApiError::bad_gateway("download_failed"))?
            .bytes()
            .await?;

        if s.server_type == ServerType::Valheim
            && (parsed.path().ends_with(".zip") || parsed.host_str().unwrap_or("").contains("thunderstore.io"))
        {
            let slug: String = preferred
                .unwrap_or("valheim-mod")
                .trim_end_matches(".zip")
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
                .collect();
            let tmp = std::env::temp_dir().join(format!("zimamc-mod-{}.zip", chrono::Utc::now().timestamp_millis()));
            fs::write(&tmp, &bytes)?;
            let target = safe_join(&dir, &slug)?;
            let res = extract_zip_smart(&tmp, &target, true);
            let _ = fs::remove_file(&tmp);
            res?;
            chown_for_server(&target, &self.cfg);
            return Ok(slug);
        }

        let guessed = parsed
            .path_segments()
            .and_then(|mut segs| segs.next_back())
            .filter(|v| !v.is_empty())
            .unwrap_or("addon");
        let mut base: String = preferred
            .filter(|p| !p.trim().is_empty())
            .unwrap_or(guessed)
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
            .collect();
        if !spec.extensions.iter().any(|ext| base.to_lowercase().ends_with(ext)) {
            base.push_str(&spec.extensions[0]);
        }
        let dest = safe_join(&dir, &base)?;
        fs::write(&dest, &bytes)?;
        chown_for_server(&dest, &self.cfg);
        Ok(base)
    }

    pub async fn resolve_github_asset(&self, repo: &str, ext: &str) -> ApiResult<(String, String)> {
        let body: Value = self
            .client
            .get(format!("https://api.github.com/repos/{repo}/releases/latest"))
            .header("User-Agent", "ZimaMC/0.12")
            .send()
            .await?
            .json()
            .await?;
        let assets = body["assets"].as_array().ok_or_else(|| {
            ApiError::not_found("no_compatible_version").with_param("version", ext.to_string())
        })?;
        for a in assets {
            if let (Some(name), Some(url)) = (a["name"].as_str(), a["browser_download_url"].as_str()) {
                if name.to_lowercase().ends_with(ext) {
                    return Ok((url.to_string(), name.to_string()));
                }
            }
        }
        Err(ApiError::not_found("no_compatible_version").with_param("version", ext.to_string()))
    }

    pub async fn search(&self, s: &ServerConfig, q: &str) -> ApiResult<Vec<AddonItem>> {
        match s.server_type {
            ServerType::Valheim => self.search_valheim(q).await,
            ServerType::Pumpkin => {
                let term = if q.trim().is_empty() {
                    "pumpkin minecraft plugin".into()
                } else {
                    format!("{} pumpkin minecraft plugin", q.trim())
                };
                self.search_github("pumpkin", &term, ".wasm").await
            }
            ServerType::Terraria => {
                let term = if q.trim().is_empty() {
                    "tshock plugin terraria".into()
                } else {
                    format!("{} tshock plugin", q.trim())
                };
                self.search_github("tshock", &term, ".dll").await
            }
            ServerType::Factorio => self.search_factorio(q).await,
            _ => Ok(vec![]),
        }
    }

    async fn search_valheim(&self, q: &str) -> ApiResult<Vec<AddonItem>> {
        let all = {
            let hit = self.thunderstore.read().unwrap().clone();
            if let Some((at, items)) = hit {
                if at.elapsed() < Duration::from_secs(1800) {
                    Some(items)
                } else {
                    None
                }
            } else {
                None
            }
        };
        let items = match all {
            Some(i) => i,
            None => {
                let raw: Vec<Value> = self
                    .client
                    .get("https://valheim.thunderstore.io/api/v1/package/")
                    .header("User-Agent", "ZimaMC/0.12")
                    .send()
                    .await?
                    .json()
                    .await?;
                let mut parsed = Vec::new();
                for p in raw {
                    let name = p["name"].as_str().unwrap_or("");
                    if name == "r2modman" || name.is_empty() {
                        continue;
                    }
                    let Some(vs) = p["versions"].as_array() else { continue };
                    let Some(v) = vs.first() else { continue };
                    let downloads: u64 = vs.iter().map(|x| x["downloads"].as_u64().unwrap_or(0)).sum();
                    parsed.push(AddonItem {
                        id: p["full_name"].as_str().unwrap_or(name).to_string(),
                        title: name.replace('_', " "),
                        author: p["owner"].as_str().unwrap_or("").to_string(),
                        description: v["description"].as_str().unwrap_or("").to_string(),
                        icon_url: v["icon"].as_str().map(String::from),
                        downloads: Some(downloads),
                        version: v["version_number"].as_str().map(String::from),
                        download_url: v["download_url"].as_str().map(String::from),
                        homepage_url: p["package_url"].as_str().map(String::from),
                        categories: p["categories"].as_array().map(|a| {
                            a.iter().take(3).filter_map(|x| x.as_str().map(String::from)).collect()
                        }),
                        file_name: Some(format!("{name}.zip")),
                    });
                }
                parsed.sort_by(|a, b| b.downloads.cmp(&a.downloads));
                *self.thunderstore.write().unwrap() = Some((Instant::now(), parsed.clone()));
                parsed
            }
        };
        let needle = q.trim().to_lowercase();
        Ok(items
            .into_iter()
            .filter(|i| {
                needle.is_empty()
                    || i.title.to_lowercase().contains(&needle)
                    || i.description.to_lowercase().contains(&needle)
                    || i.author.to_lowercase().contains(&needle)
            })
            .take(24)
            .collect())
    }

    async fn search_github(&self, prefix: &str, query: &str, ext: &str) -> ApiResult<Vec<AddonItem>> {
        let key = format!("{prefix}:{}", query.to_lowercase());
        if let Some((at, items)) = self.gh_cache.read().unwrap().get(&key) {
            if at.elapsed() < Duration::from_secs(900) {
                return Ok(items.clone());
            }
        }
        let mut url = Url::parse("https://api.github.com/search/repositories").unwrap();
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("sort", "stars")
            .append_pair("per_page", "18");
        let body: Value = self
            .client
            .get(url.as_str())
            .header("User-Agent", "ZimaMC/0.12")
            .send()
            .await?
            .json()
            .await?;
        let items: Vec<AddonItem> = body["items"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|r| {
                let name = r["name"].as_str().unwrap_or("").to_string();
                AddonItem {
                    id: r["full_name"].as_str().unwrap_or(&name).to_string(),
                    title: name.clone(),
                    author: r["owner"]["login"].as_str().unwrap_or("").to_string(),
                    description: r["description"].as_str().unwrap_or("").to_string(),
                    icon_url: r["owner"]["avatar_url"].as_str().map(String::from),
                    downloads: r["stargazers_count"].as_u64(),
                    version: None,
                    download_url: None,
                    homepage_url: r["html_url"].as_str().map(String::from),
                    categories: None,
                    file_name: Some(format!("{name}{ext}")),
                }
            })
            .collect();
        self.gh_cache.write().unwrap().insert(key, (Instant::now(), items.clone()));
        Ok(items)
    }

    async fn search_factorio(&self, q: &str) -> ApiResult<Vec<AddonItem>> {
        let body: Value = self
            .client
            .get("https://mods.factorio.com/api/mods?page_size=40&sort=top")
            .header("User-Agent", "ZimaMC/0.12")
            .send()
            .await?
            .json()
            .await?;
        let needle = q.trim().to_lowercase();
        Ok(body["results"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|m| {
                let name = m["name"].as_str()?.to_string();
                let title = m["title"].as_str().unwrap_or(&name).to_string();
                let summary = m["summary"].as_str().unwrap_or("").to_string();
                if !needle.is_empty()
                    && !title.to_lowercase().contains(&needle)
                    && !summary.to_lowercase().contains(&needle)
                    && !name.to_lowercase().contains(&needle)
                {
                    return None;
                }
                Some(AddonItem {
                    id: name.clone(),
                    title,
                    author: m["owner"].as_str().unwrap_or("").to_string(),
                    description: summary,
                    icon_url: m["thumbnail"].as_str().map(|t| format!("https://assets-mod.factorio.com{t}")),
                    downloads: m["downloads_count"].as_u64(),
                    version: m["latest_release"]["version"].as_str().map(String::from),
                    download_url: None,
                    homepage_url: Some(format!("https://mods.factorio.com/mod/{name}")),
                    categories: None,
                    file_name: m["latest_release"]["file_name"].as_str().map(String::from),
                })
            })
            .take(24)
            .collect())
    }
}
