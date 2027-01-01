use std::{
    collections::{HashMap, HashSet},
    sync::RwLock,
    time::{Duration, Instant},
};
use regex::Regex;
use reqwest::Client;
use serde_json::Value;

use crate::{
    error::{ApiError, ApiResult},
    games::compare_versions,
    store::ServerType,
};

const TTL: Duration = Duration::from_secs(3600);

pub struct VersionCache {
    client: Client,
    cache: RwLock<HashMap<String, (Instant, Vec<String>)>>,
}

impl VersionCache {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            cache: RwLock::new(HashMap::new()),
        }
    }

    pub async fn list(&self, t: ServerType) -> ApiResult<Vec<String>> {
        match self.loader_versions(t).await {
            Ok(v) if !v.is_empty() => Ok(v),
            Err(e) if t == ServerType::Vanilla => Err(e),
            _ => self.loader_versions(ServerType::Vanilla).await,
        }
    }

    async fn loader_versions(&self, t: ServerType) -> ApiResult<Vec<String>> {
        match t {
            ServerType::Bedrock
            | ServerType::Valheim
            | ServerType::Factorio
            | ServerType::Palworld
            | ServerType::Terraria
            | ServerType::Vintagestory => {
                Ok(vec!["latest".into()])
            }
            ServerType::Pumpkin => self.cached("pumpkin", || self.pumpkin_versions()).await,
            ServerType::Paper => self.cached("paper", || self.paper_versions("paper")).await,
            ServerType::Folia => self.cached("folia", || self.paper_versions("folia")).await,
            ServerType::Fabric => self.cached("fabric", || self.fabric_versions()).await,
            ServerType::Forge => self.cached("forge", || self.forge_versions()).await,
            ServerType::Vanilla => self.cached("vanilla", || self.mojang_versions()).await,
        }
    }

    async fn cached<F, Fut>(&self, key: &str, f: F) -> ApiResult<Vec<String>>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = ApiResult<Vec<String>>>,
    {
        if let Some((at, vs)) = self.cache.read().unwrap().get(key) {
            if at.elapsed() < TTL {
                return Ok(vs.clone());
            }
        }
        let vs = f().await?;
        self.cache.write().unwrap().insert(key.to_string(), (Instant::now(), vs.clone()));
        Ok(vs)
    }

    async fn mojang_versions(&self) -> ApiResult<Vec<String>> {
        let body: Value = self
            .client
            .get("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")
            .send()
            .await?
            .json()
            .await?;
        let arr = body["versions"].as_array().ok_or_else(|| ApiError::bad_gateway("versions_unavailable"))?;
        let vs: Vec<String> = arr
            .iter()
            .filter(|v| v["type"].as_str() == Some("release"))
            .filter_map(|v| v["id"].as_str().map(String::from))
            .collect();
        Ok(sort_releases(vs))
    }

    async fn paper_versions(&self, project: &str) -> ApiResult<Vec<String>> {
        for url in [
            format!("https://fill.papermc.io/v3/projects/{project}"),
            format!("https://api.papermc.io/v2/projects/{project}"),
        ] {
            if let Ok(resp) = self.client.get(&url).send().await {
                if let Ok(body) = resp.json::<Value>().await {
                    let mut raw = Vec::new();
                    if let Some(arr) = body["versions"].as_array() {
                        raw.extend(arr.iter().filter_map(|v| v.as_str().map(String::from)));
                    } else if let Some(obj) = body["versions"].as_object() {
                        for vals in obj.values() {
                            if let Some(arr) = vals.as_array() {
                                raw.extend(arr.iter().filter_map(|v| v.as_str().map(String::from)));
                            }
                        }
                    }
                    let sorted = sort_releases(raw);
                    if !sorted.is_empty() {
                        return Ok(sorted);
                    }
                }
            }
        }
        Err(ApiError::bad_gateway("versions_unavailable"))
    }

    async fn fabric_versions(&self) -> ApiResult<Vec<String>> {
        let body: Value = self
            .client
            .get("https://meta.fabricmc.net/v2/versions/game")
            .send()
            .await?
            .json()
            .await?;
        let arr = body.as_array().ok_or_else(|| ApiError::bad_gateway("versions_unavailable"))?;
        let vs: Vec<String> = arr
            .iter()
            .filter(|v| v["stable"].as_bool() == Some(true))
            .filter_map(|v| v["version"].as_str().map(String::from))
            .collect();
        Ok(sort_releases(vs))
    }

    async fn forge_versions(&self) -> ApiResult<Vec<String>> {
        let body: Value = self
            .client
            .get("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json")
            .send()
            .await?
            .json()
            .await?;
        let promos = body["promos"].as_object().ok_or_else(|| ApiError::bad_gateway("versions_unavailable"))?;
        let vs: Vec<String> = promos
            .keys()
            .map(|k| k.trim_end_matches("-latest").trim_end_matches("-recommended").to_string())
            .collect();
        Ok(sort_releases(vs))
    }

    async fn pumpkin_versions(&self) -> ApiResult<Vec<String>> {
        let resp = self
            .client
            .get("https://api.github.com/repos/Pumpkin-MC/Pumpkin/releases?per_page=10")
            .header("User-Agent", "ZimaMC")
            .send()
            .await;
        if let Ok(r) = resp {
            if let Ok(arr) = r.json::<Vec<Value>>().await {
                let tags: Vec<String> = arr
                    .iter()
                    .filter_map(|v| v["tag_name"].as_str().map(String::from))
                    .filter(|t| !t.is_empty() && t != "canary")
                    .collect();
                if !tags.is_empty() {
                    return Ok(tags);
                }
            }
        }
        Ok(vec!["latest".into()])
    }
}

fn sort_releases(vs: Vec<String>) -> Vec<String> {
    let re = Regex::new(r"^\d+\.\d+(\.\d+)?$").unwrap();
    let set: HashSet<String> = vs.into_iter().filter(|v| re.is_match(v)).collect();
    let mut out: Vec<String> = set.into_iter().collect();
    out.sort_by(|a, b| compare_versions(b, a));
    out
}
