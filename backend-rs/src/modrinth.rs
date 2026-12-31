use std::{collections::HashSet, fs, path::Path};
use reqwest::Client;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha512};

use crate::{
    config::Config,
    error::{ApiError, ApiResult},
    files::{chown_for_server, safe_join},
    games::content_kind,
    store::{InstalledProject, ServerConfig},
};

const API: &str = "https://api.modrinth.com/v2";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub project_id: String,
    pub slug: String,
    pub title: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    pub downloads: u64,
    pub author: String,
    pub tags: Vec<String>,
    pub client_required: bool,
    pub installed: bool,
}

pub struct Modrinth {
    client: Client,
    cfg: Config,
}

impl Modrinth {
    pub fn new(client: Client, cfg: Config) -> Self {
        Self { client, cfg }
    }

    async fn get_json(&self, url: &str) -> ApiResult<Value> {
        let resp = self
            .client
            .get(url)
            .header("User-Agent", "ZimaMC/0.12 (https://github.com/jirkacepelka/ZimaMC)")
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(ApiError::bad_gateway("modrinth_error"));
        }
        resp.json::<Value>().await.map_err(|_| ApiError::bad_gateway("modrinth_error"))
    }

    pub fn manual_jars(&self, s: &ServerConfig) -> Vec<String> {
        let Some(kind) = content_kind(s.server_type) else {
            return vec![];
        };
        let dir = self.cfg.server_dir(&s.id, s.storage.as_deref()).join(kind.dir);
        let tracked: HashSet<&str> = s.projects.iter().map(|p| p.file_name.as_str()).collect();
        let Ok(rd) = fs::read_dir(&dir) else { return vec![] };
        let mut out: Vec<String> = rd
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                if name.to_lowercase().ends_with(".jar") && !tracked.contains(name.as_str()) {
                    Some(name)
                } else {
                    None
                }
            })
            .collect();
        out.sort();
        out
    }

    pub async fn search(&self, s: &ServerConfig, q: &str, offset: u32, category: Option<&str>) -> ApiResult<Value> {
        let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
        let mut facets = vec![
            vec![format!("project_type:{}", kind.project_type)],
            vec![format!("categories:{}", kind.loader)],
            vec![format!("versions:{}", s.version)],
            vec!["server_side:required".into(), "server_side:optional".into()],
        ];
        if let Some(cat) = category.filter(|c| !c.is_empty()) {
            facets.push(vec![format!("categories:{cat}")]);
        }
        let facets_json = serde_json::to_string(&facets).unwrap();
        let mut url = url::Url::parse(&format!("{API}/search")).unwrap();
        url.query_pairs_mut()
            .append_pair("query", q)
            .append_pair("limit", "20")
            .append_pair("offset", &offset.to_string())
            .append_pair("facets", &facets_json);

        let body = self.get_json(url.as_str()).await?;
        let installed_ids: HashSet<&str> = s.projects.iter().map(|p| p.project_id.as_str()).collect();
        let hits: Vec<SearchHit> = body["hits"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|h| {
                let pid = h["project_id"].as_str().unwrap_or_default().to_string();
                let cats: Vec<String> = h["display_categories"]
                    .as_array()
                    .or_else(|| h["categories"].as_array())
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect();
                SearchHit {
                    installed: installed_ids.contains(pid.as_str()),
                    project_id: pid,
                    slug: h["slug"].as_str().unwrap_or_default().to_string(),
                    title: h["title"].as_str().unwrap_or_default().to_string(),
                    description: h["description"].as_str().unwrap_or_default().to_string(),
                    icon_url: h["icon_url"].as_str().filter(|u| !u.is_empty()).map(String::from),
                    downloads: h["downloads"].as_u64().unwrap_or(0),
                    author: h["author"].as_str().unwrap_or_default().to_string(),
                    tags: cats,
                    client_required: h["client_side"].as_str() == Some("required"),
                }
            })
            .collect();
        Ok(json!({
            "hits": hits,
            "total": body["total_hits"].as_u64().unwrap_or(hits.len() as u64),
        }))
    }

    pub async fn categories(&self, s: &ServerConfig) -> ApiResult<Vec<String>> {
        let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
        let body = self.get_json(&format!("{API}/tag/category")).await?;
        let cats: Vec<String> = body
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|c| c["project_type"].as_str() == Some(kind.project_type) && c["header"].as_str() == Some("categories"))
            .filter_map(|c| c["name"].as_str().map(String::from))
            .collect();
        Ok(cats)
    }

    pub async fn details(&self, s: &ServerConfig, pid: &str) -> ApiResult<Value> {
        let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
        let proj = self.get_json(&format!("{API}/project/{pid}")).await?;
        let ver = self.best_version(pid, kind.loader, &s.version).await.ok();
        Ok(json!({
            "projectId": proj["id"].as_str().unwrap_or(pid),
            "slug": proj["slug"].as_str().unwrap_or(""),
            "title": proj["title"].as_str().unwrap_or(""),
            "description": proj["description"].as_str().unwrap_or(""),
            "body": proj["body"].as_str().unwrap_or(""),
            "iconUrl": proj["icon_url"].as_str(),
            "downloads": proj["downloads"].as_u64().unwrap_or(0),
            "updated": proj["updated"].as_str(),
            "clientRequired": proj["client_side"].as_str() == Some("required"),
            "sourceUrl": proj["source_url"].as_str(),
            "wikiUrl": proj["wiki_url"].as_str(),
            "issuesUrl": proj["issues_url"].as_str(),
            "license": proj["license"]["id"].as_str(),
            "compatible": ver.is_some(),
            "latestVersion": ver.as_ref().and_then(|v| v["name"].as_str()),
            "latestChannel": ver.as_ref().and_then(|v| v["version_type"].as_str()),
            "changelog": ver.as_ref().and_then(|v| v["changelog"].as_str()),
        }))
    }

    async fn best_version(&self, pid: &str, loader: &str, mc_version: &str) -> ApiResult<Value> {
        let mut url = url::Url::parse(&format!("{API}/project/{pid}/version")).unwrap();
        url.query_pairs_mut()
            .append_pair("loaders", &format!("[\"{loader}\"]"))
            .append_pair("game_versions", &format!("[\"{mc_version}\"]"));
        let versions = self.get_json(url.as_str()).await?;
        let arr = versions.as_array().ok_or_else(|| {
            ApiError::not_found("no_compatible_version").with_param("version", mc_version.to_string())
        })?;
        arr.iter()
            .find(|v| v["version_type"].as_str() == Some("release"))
            .or_else(|| arr.first())
            .cloned()
            .ok_or_else(|| {
                ApiError::not_found("no_compatible_version").with_param("version", mc_version.to_string())
            })
    }

    pub async fn install(&self, s: &ServerConfig, pid: &str) -> ApiResult<Vec<InstalledProject>> {
        let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
        let dir = self.cfg.server_dir(&s.id, s.storage.as_deref()).join(kind.dir);
        fs::create_dir_all(&dir)?;

        let mut seen = HashSet::new();
        let mut queue = vec![pid.to_string()];
        let mut installed = Vec::new();

        while let Some(cur) = queue.pop() {
            if !seen.insert(cur.clone()) {
                continue;
            }
            let proj = self.get_json(&format!("{API}/project/{cur}")).await?;
            let ver = self.best_version(&cur, kind.loader, &s.version).await?;
            let files = ver["files"].as_array().ok_or_else(|| ApiError::bad_gateway("modrinth_error"))?;
            let file = files
                .iter()
                .find(|f| f["primary"].as_bool() == Some(true))
                .or_else(|| files.first())
                .ok_or_else(|| ApiError::bad_gateway("modrinth_error"))?;
            let file_name = Path::new(file["filename"].as_str().unwrap_or("plugin.jar"))
                .file_name()
                .unwrap()
                .to_string_lossy()
                .to_string();
            let dl_url = file["url"].as_str().ok_or_else(|| ApiError::bad_gateway("modrinth_error"))?;
            let expected_sha512 = file["hashes"]["sha512"].as_str();

            let bytes = self.client.get(dl_url).send().await?.bytes().await?;
            if let Some(exp) = expected_sha512 {
                let got = hex::encode(Sha512::digest(&bytes));
                if got != exp {
                    return Err(ApiError::bad_gateway("checksum_mismatch"));
                }
            }

            // Remove old jar if updating
            if let Some(prev) = s.projects.iter().find(|p| p.project_id == cur) {
                if prev.file_name != file_name {
                    let _ = fs::remove_file(dir.join(&prev.file_name));
                }
            }
            let dest = safe_join(&dir, &file_name)?;
            fs::write(&dest, &bytes)?;
            chown_for_server(&dest, &self.cfg);

            installed.push(InstalledProject {
                project_id: proj["id"].as_str().unwrap_or(&cur).to_string(),
                version_id: ver["id"].as_str().unwrap_or("").to_string(),
                title: proj["title"].as_str().unwrap_or(&cur).to_string(),
                file_name,
                icon_url: proj["icon_url"].as_str().filter(|u| !u.is_empty()).map(String::from),
            });

            if let Some(deps) = ver["dependencies"].as_array() {
                for dep in deps {
                    if dep["dependency_type"].as_str() == Some("required") {
                        if let Some(dpid) = dep["project_id"].as_str() {
                            if !s.projects.iter().any(|p| p.project_id == dpid) {
                                queue.push(dpid.to_string());
                            }
                        }
                    }
                }
            }
        }
        Ok(installed)
    }

    pub fn uninstall(&self, s: &ServerConfig, pid: &str) -> ApiResult<()> {
        let kind = content_kind(s.server_type).ok_or_else(|| ApiError::bad_request("no_plugins_for_vanilla"))?;
        let p = s
            .projects
            .iter()
            .find(|x| x.project_id == pid)
            .ok_or_else(|| ApiError::not_found("not_installed"))?;
        let dir = self.cfg.server_dir(&s.id, s.storage.as_deref()).join(kind.dir);
        let _ = fs::remove_file(safe_join(&dir, &p.file_name)?);
        Ok(())
    }

    pub async fn check_updates(&self, s: &ServerConfig) -> Vec<Value> {
        let Some(kind) = content_kind(s.server_type) else {
            return vec![];
        };
        let mut updates = Vec::new();
        for p in &s.projects {
            if let Ok(v) = self.best_version(&p.project_id, kind.loader, &s.version).await {
                if v["id"].as_str() != Some(p.version_id.as_str()) {
                    updates.push(json!({
                        "projectId": p.project_id,
                        "latestName": v["name"].as_str().unwrap_or(""),
                    }));
                }
            }
        }
        updates
    }
}
