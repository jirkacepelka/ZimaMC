use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket},
    sync::RwLock,
    time::{Duration, Instant},
};
use rand::RngCore;
use reqwest::Client;
use serde_json::{Value, json};

use crate::{
    config::VERSION,
    error::{ApiError, ApiResult},
};

const CF_API: &str = "https://api.cloudflare.com/client/v4";
const PLAYIT_API: &str = "https://api.playit.gg";

pub fn lan_ip() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    Some(sock.local_addr().ok()?.ip().to_string())
}

pub fn is_cgnat(ip: &str) -> bool {
    let Ok(addr) = ip.parse::<Ipv4Addr>() else { return false };
    let o = addr.octets();
    (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
        || o[0] == 10
        || (o[0] == 172 && (16..=31).contains(&o[1]))
        || (o[0] == 192 && o[1] == 168)
}

pub fn fqdn(name: &str, zone_name: &str) -> String {
    let n = name.trim().to_lowercase();
    let n = n.trim_end_matches('.');
    if n.is_empty() || n == "@" {
        return zone_name.to_string();
    }
    if n == zone_name || n.ends_with(&format!(".{zone_name}")) {
        n.to_string()
    } else {
        format!("{n}.{zone_name}")
    }
}

pub fn is_valid_subdomain(name: &str) -> bool {
    if name.is_empty() || name == "@" {
        return true;
    }
    name.split('.').all(|seg| {
        !seg.is_empty()
            && seg.len() <= 63
            && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            && !seg.starts_with('-')
            && !seg.ends_with('-')
    })
}

pub fn cloudflare_token_url() -> &'static str {
    "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22edit%22%7D%5D&name=ZimaMC&accountId=*&zoneId=all"
}

pub struct Network {
    client: Client,
    pub_ip_cache: RwLock<Option<(Instant, String)>>,
    claim_code: RwLock<Option<String>>,
    mapped_ports: RwLock<HashSet<u16>>,
}

impl Network {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            pub_ip_cache: RwLock::new(None),
            claim_code: RwLock::new(None),
            mapped_ports: RwLock::new(HashSet::new()),
        }
    }

    pub async fn public_ip(&self, force: bool) -> Option<String> {
        if !force {
            if let Some((at, ip)) = self.pub_ip_cache.read().unwrap().as_ref() {
                if at.elapsed() < Duration::from_secs(300) {
                    return Some(ip.clone());
                }
            }
        }
        let ip = self
            .client
            .get("https://api.ipify.org")
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .ok()?
            .text()
            .await
            .ok()?
            .trim()
            .to_string();
        if ip.parse::<Ipv4Addr>().is_ok() {
            *self.pub_ip_cache.write().unwrap() = Some((Instant::now(), ip.clone()));
            Some(ip)
        } else {
            None
        }
    }

    // ---- UPnP ----

    pub async fn open_port(&self, port: u16, udp: bool) -> ApiResult<()> {
        let local_ip = lan_ip()
            .and_then(|s| s.parse::<IpAddr>().ok())
            .ok_or_else(|| ApiError::bad_gateway("upnp_failed"))?;
        let gw = tokio::time::timeout(
            Duration::from_secs(10),
            igd_next::aio::tokio::search_gateway(Default::default()),
        )
        .await
        .map_err(|_| ApiError::bad_gateway("upnp_timeout"))?
        .map_err(|_| ApiError::bad_gateway("upnp_timeout"))?;
        let proto = if udp {
            igd_next::PortMappingProtocol::UDP
        } else {
            igd_next::PortMappingProtocol::TCP
        };
        gw.add_port(proto, port, SocketAddr::new(local_ip, port), 7200, &format!("ZimaMC {port}"))
            .await
            .map_err(|_| ApiError::bad_gateway("upnp_failed"))?;
        self.mapped_ports.write().unwrap().insert(port);
        Ok(())
    }

    pub fn is_mapped(&self, port: u16) -> bool {
        self.mapped_ports.read().unwrap().contains(&port)
    }

    pub async fn check_reachable(&self, target: &str) -> Value {
        let url = format!("https://api.mcsrvstat.us/3/{target}");
        match self.client.get(&url).timeout(Duration::from_secs(8)).send().await {
            Ok(r) => match r.json::<Value>().await {
                Ok(body) => json!({ "reachable": body["online"].as_bool() == Some(true) }),
                Err(_) => json!({ "reachable": Value::Null }),
            },
            Err(_) => json!({ "reachable": Value::Null }),
        }
    }

    // ---- Cloudflare ----

    async fn cf_call(&self, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> ApiResult<Value> {
        let mut req = self
            .client
            .request(method, format!("{CF_API}{path}"))
            .bearer_auth(token);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp: Value = req.send().await?.json().await.map_err(|_| ApiError::bad_gateway("cloudflare_error"))?;
        if resp["success"].as_bool() != Some(true) {
            let errs = resp["errors"].as_array();
            let bad_tok = errs
                .map(|arr| arr.iter().any(|e| matches!(e["code"].as_i64(), Some(1000 | 9109 | 6003))))
                .unwrap_or(false);
            if bad_tok {
                return Err(ApiError::bad_request("cloudflare_bad_token"));
            }
            let msg = errs
                .map(|arr| {
                    arr.iter()
                        .filter_map(|e| e["message"].as_str())
                        .collect::<Vec<_>>()
                        .join("; ")
                })
                .unwrap_or_default();
            return Err(ApiError::bad_gateway("cloudflare_error").with_param("message", msg));
        }
        Ok(resp["result"].clone())
    }

    pub async fn cf_verify(&self, token: &str) -> ApiResult<()> {
        if token.len() < 20 {
            return Err(ApiError::bad_request("cloudflare_bad_token"));
        }
        let res = self.cf_call(token, reqwest::Method::GET, "/user/tokens/verify", None).await?;
        if res["status"].as_str() != Some("active") {
            return Err(ApiError::bad_request("cloudflare_bad_token"));
        }
        Ok(())
    }

    pub async fn cf_zones(&self, token: &str) -> ApiResult<Vec<Value>> {
        let res = self
            .cf_call(token, reqwest::Method::GET, "/zones?per_page=50&status=active", None)
            .await?;
        Ok(res
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|z| json!({ "id": z["id"], "name": z["name"] }))
            .collect())
    }

    async fn cf_upsert(&self, token: &str, zone_id: &str, rec: Value, known_id: Option<&str>) -> ApiResult<String> {
        let mut id = known_id.map(String::from);
        if id.is_none() {
            let rtype = rec["type"].as_str().unwrap_or("A");
            let rname = rec["name"].as_str().unwrap_or("");
            let path = format!("/zones/{zone_id}/dns_records?type={rtype}&name={rname}");
            if let Ok(existing) = self.cf_call(token, reqwest::Method::GET, &path, None).await {
                id = existing
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|r| r["id"].as_str())
                    .map(String::from);
            }
        }
        if let Some(ref existing_id) = id {
            let path = format!("/zones/{zone_id}/dns_records/{existing_id}");
            if let Ok(updated) = self.cf_call(token, reqwest::Method::PUT, &path, Some(rec.clone())).await {
                if let Some(rid) = updated["id"].as_str() {
                    return Ok(rid.to_string());
                }
            }
        }
        let created = self
            .cf_call(token, reqwest::Method::POST, &format!("/zones/{zone_id}/dns_records"), Some(rec))
            .await?;
        Ok(created["id"].as_str().unwrap_or("").to_string())
    }

    pub async fn cf_apply_domain(
        &self,
        token: &str,
        zone_id: &str,
        host: &str,
        ip: &str,
        port: u16,
        known_a: Option<&str>,
        known_srv: Option<&str>,
    ) -> ApiResult<(String, Option<String>)> {
        let a_rec = json!({
            "type": "A",
            "name": host,
            "content": ip,
            "ttl": 60,
            "proxied": false,
            "comment": "Managed by ZimaMC",
        });
        let a_id = self.cf_upsert(token, zone_id, a_rec, known_a).await?;
        let srv_id = if port != 25565 {
            let srv_rec = json!({
                "type": "SRV",
                "name": format!("_minecraft._tcp.{host}"),
                "ttl": 60,
                "comment": "Managed by ZimaMC",
                "data": { "priority": 0, "weight": 5, "port": port, "target": host },
            });
            Some(self.cf_upsert(token, zone_id, srv_rec, known_srv).await?)
        } else {
            if let Some(old_srv) = known_srv {
                self.cf_delete_record(token, zone_id, old_srv).await;
            }
            None
        };
        Ok((a_id, srv_id))
    }

    pub async fn cf_delete_record(&self, token: &str, zone_id: &str, id: &str) {
        let _ = self
            .cf_call(token, reqwest::Method::DELETE, &format!("/zones/{zone_id}/dns_records/{id}"), None)
            .await;
    }

    // ---- Playit.gg ----

    async fn playit_call(&self, path: &str, body: Value, secret: Option<&str>) -> ApiResult<Value> {
        let mut req = self.client.post(format!("{PLAYIT_API}{path}")).json(&body);
        if let Some(k) = secret {
            req = req.header("Authorization", format!("Agent-Key {k}"));
        }
        let resp: Value = req.send().await?.json().await.map_err(|_| ApiError::bad_gateway("playit_error"))?;
        if resp["status"].as_str() != Some("success") {
            return Err(ApiError::bad_gateway("playit_error").with_param("message", resp["data"].to_string()));
        }
        Ok(resp["data"].clone())
    }

    pub fn playit_start_claim(&self) -> String {
        let mut buf = [0u8; 5];
        rand::thread_rng().fill_bytes(&mut buf);
        let code = hex::encode(buf);
        *self.claim_code.write().unwrap() = Some(code.clone());
        format!("https://playit.gg/claim/{code}")
    }

    pub async fn playit_poll_claim(&self) -> ApiResult<(String, Option<String>)> {
        let code = self
            .claim_code
            .read()
            .unwrap()
            .clone()
            .ok_or_else(|| ApiError::bad_request("playit_no_claim"))?;
        let state = self
            .playit_call(
                "/claim/setup",
                json!({ "code": code, "agent_type": "self-managed", "version": format!("ZimaMC {VERSION}") }),
                None,
            )
            .await?;
        let state_str = state.as_str().unwrap_or("WaitingForUserVisit").to_string();
        if state_str != "UserAccepted" {
            return Ok((state_str, None));
        }
        let ex = self
            .playit_call("/claim/exchange", json!({ "code": code }), None)
            .await?;
        let secret = ex["secret_key"]
            .as_str()
            .ok_or_else(|| ApiError::bad_gateway("playit_error"))?
            .to_string();
        *self.claim_code.write().unwrap() = None;
        Ok(("Connected".into(), Some(secret)))
    }

    pub async fn playit_agent_id(&self, secret: &str) -> ApiResult<String> {
        let data = self.playit_call("/agents/rundata", json!({}), Some(secret)).await?;
        data["agent_id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| ApiError::bad_gateway("playit_error"))
    }

    pub async fn playit_create_tunnel(&self, secret: &str, agent_id: &str, name: &str, local_port: u16) -> ApiResult<String> {
        let data = self
            .playit_call(
                "/tunnels/create",
                json!({
                    "name": name.chars().take(60).collect::<String>(),
                    "tunnel_type": "minecraft-java",
                    "port_type": "tcp",
                    "port_count": 1,
                    "origin": { "type": "agent", "data": { "agent_id": agent_id, "local_ip": "127.0.0.1", "local_port": local_port } },
                    "enabled": true,
                    "alloc": null,
                    "firewall_id": null,
                    "proxy_protocol": null,
                }),
                Some(secret),
            )
            .await?;
        data["id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| ApiError::bad_gateway("playit_error"))
    }

    pub async fn playit_tunnel_address(&self, secret: &str, tunnel_id: &str) -> Option<String> {
        let data = self
            .playit_call("/tunnels/list", json!({ "tunnel_id": tunnel_id, "agent_id": null }), Some(secret))
            .await
            .ok()?;
        let t = data["tunnels"]
            .as_array()?
            .iter()
            .find(|x| x["id"].as_str() == Some(tunnel_id))?;
        if t["alloc"]["status"].as_str() != Some("allocated") {
            return None;
        }
        let d = &t["alloc"]["data"];
        if let Some(srv) = d["assigned_srv"].as_str().filter(|s| !s.is_empty()) {
            return Some(srv.to_string());
        }
        let dom = d["assigned_domain"].as_str()?;
        let port = d["port_start"].as_u64()?;
        Some(format!("{dom}:{port}"))
    }

    pub async fn playit_delete_tunnel(&self, secret: &str, tunnel_id: &str) {
        let _ = self
            .playit_call("/tunnels/delete", json!({ "tunnel_id": tunnel_id }), Some(secret))
            .await;
    }
}
