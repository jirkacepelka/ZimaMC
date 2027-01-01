mod addons;
mod app;
mod auth;
mod backups;
mod config;
mod crash;
mod docker;
mod error;
mod files;
mod games;
mod modrinth;
mod network;
mod resources;
mod sleep;
mod storage;
mod store;
mod versions;

use std::{net::SocketAddr, time::Duration};
use chrono::{DateTime, Local, Timelike, Utc};
use tokio::net::TcpListener;

use crate::{
    app::{AppState, build_router},
    config::{Config, VERSION},
    games::meta_for,
    network::fqdn,
};

#[tokio::main]
async fn main() {
    let cfg = Config::from_env();
    let addr: SocketAddr = format!("{}:{}", cfg.host, cfg.port)
        .parse()
        .expect("valid HOST:PORT");

    let state = AppState::new(cfg.clone());
    if std::env::var("RESET_PASSWORD").as_deref() == Ok("true") {
        state.auth.reset();
        eprintln!("[ZimaMC] Password reset requested via RESET_PASSWORD=true");
    }

    // 1. Live refresh every 4s (status, Docker stats, player counts)
    let st_live = state.clone();
    tokio::spawn(async move {
        loop {
            st_live.refresh_live().await;
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
    });

    // 2. Auto-start servers marked autoStart on boot
    let st_auto = state.clone();
    tokio::spawn(async move {
        let data = st_auto.store.read();
        for s in data.servers {
            if s.auto_start && !st_auto.docker.is_running(&s.id).await {
                let _ = st_auto.docker.start(&s, false).await;
                if data.settings.network.upnp {
                    let udp = meta_for(s.server_type).protocol == "udp";
                    let _ = st_auto.network.open_port(s.port, udp).await;
                }
            }
        }
    });

    // 3. Automatic scheduled backups every 60s
    let st_bk = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let servers = st_bk.store.read().servers;
            let now = Utc::now();
            for s in servers {
                if s.backup.every_hours == 0 || !st_bk.docker.is_running(&s.id).await {
                    continue;
                }
                let due = match &s.backup.last_at {
                    None => true,
                    Some(ts) => DateTime::parse_from_rfc3339(ts)
                        .map(|dt| (now - dt.with_timezone(&Utc)).num_seconds() >= (s.backup.every_hours as i64) * 3600)
                        .unwrap_or(true),
                };
                if due && !st_bk.backups.is_running(&s.id) {
                    let bk = st_bk.backups.clone();
                    let s_clone = s.clone();
                    let _ = tokio::task::spawn_blocking(move || bk.create(&s_clone, true)).await;
                }
            }
        }
    });

    // 4. Playit.gg tunnel address resolver every 15s
    let st_tun = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            let data = st_tun.store.read();
            if let Some(pl) = &data.settings.playit {
                for s in &data.servers {
                    if let Some(t) = &s.tunnel {
                        if t.address.is_none() {
                            if let Some(addr) = st_tun.network.playit_tunnel_address(&pl.secret_key, &t.tunnel_id).await {
                                let _ = st_tun.store.update_server(&s.id, |x| {
                                    if let Some(tx) = &mut x.tunnel {
                                        tx.address = Some(addr);
                                    }
                                });
                            }
                        }
                    }
                }
            }
        }
    });

    // 5. Cloudflare DDNS tick every 5 minutes
    let st_ddns = state.clone();
    tokio::spawn(async move {
        let mut last_ip: Option<String> = None;
        loop {
            tokio::time::sleep(Duration::from_secs(300)).await;
            let data = st_ddns.store.read();
            let Some(cf) = &data.settings.cloudflare else { continue };
            let ip = match data.settings.network.public_ip.clone() {
                Some(p) => Some(p),
                None => st_ddns.network.public_ip(true).await,
            };
            let Some(ip) = ip else { continue };
            if last_ip.as_deref() == Some(ip.as_str()) {
                continue;
            }
            last_ip = Some(ip.clone());
            for s in &data.servers {
                if let Some(d) = &s.domain {
                    let host = fqdn(&d.name, &d.zone_name);
                    let _ = st_ddns
                        .network
                        .cf_apply_domain(
                            &cf.token,
                            &d.zone_id,
                            &host,
                            &ip,
                            s.port,
                            d.a_record_id.as_deref(),
                            d.srv_record_id.as_deref(),
                        )
                        .await;
                }
            }
        }
    });

    // 6. Auto-sleep idle Minecraft servers & hold wake-on-connect TCP listener
    let st_sleep = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let servers = st_sleep.store.read().servers;
            for s in servers {
                let Some(sl) = &s.auto_sleep else { continue };
                if !sl.enabled || sl.idle_minutes == 0 {
                    continue;
                }
                if !matches!(
                    s.server_type,
                    crate::store::ServerType::Paper
                        | crate::store::ServerType::Folia
                        | crate::store::ServerType::Vanilla
                        | crate::store::ServerType::Fabric
                        | crate::store::ServerType::Forge
                        | crate::store::ServerType::Pumpkin
                ) {
                    continue;
                }
                let live = st_sleep.live.read().unwrap().get(&s.id).cloned();
                let Some(l) = live else { continue };
                if l.status != "online" || l.players_online > 0 {
                    continue;
                }
                let idle_secs = st_sleep
                    .last_active
                    .read()
                    .unwrap()
                    .get(&s.id)
                    .map(|t| t.elapsed().as_secs())
                    .unwrap_or(0);
                if idle_secs >= (sl.idle_minutes as u64) * 60 {
                    let _ = st_sleep.docker.stop(&s.id).await;
                    let st_wake = st_sleep.clone();
                    let s_wake = s.clone();
                    let motd = if s.properties.motd.is_empty() { s.name.clone() } else { s.properties.motd.clone() };
                    st_sleep.sleep.start_listener(
                        s.id.clone(),
                        s.port,
                        motd,
                        s.version.clone(),
                        move || {
                            let st2 = st_wake.clone();
                            let s2 = s_wake.clone();
                            tokio::spawn(async move {
                                st2.sleep.stop_listener(&s2.id);
                                st2.docker.stage.write().unwrap().insert(s2.id.clone(), "preparing".into());
                                let _ = st2.docker.start(&s2, false).await;
                            });
                        },
                    );
                }
            }
        }
    });

    // 7. Scheduled nightly restarts (optional per server, configurable hour & onlyWhenEmpty)
    let st_rest = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let now = Local::now();
            let cur_hour = now.hour() as u8;
            let today = now.format("%Y-%m-%d").to_string();
            let servers = st_rest.store.read().servers;
            for s in servers {
                let Some(ar) = &s.auto_restart else { continue };
                if !ar.enabled || ar.hour != cur_hour {
                    continue;
                }
                if ar.last_at.as_deref() == Some(today.as_str()) {
                    continue;
                }
                let live = st_rest.live.read().unwrap().get(&s.id).cloned();
                let Some(l) = live else { continue };
                if l.status != "online" || (ar.only_when_empty && l.players_online > 0) {
                    continue;
                }
                let today_clone = today.clone();
                let _ = st_rest.store.update_server(&s.id, |x| {
                    if let Some(a) = &mut x.auto_restart {
                        a.last_at = Some(today_clone);
                    }
                });
                let st2 = st_rest.clone();
                let s2 = s.clone();
                tokio::spawn(async move {
                    let _ = st2.docker.stop(&s2.id).await;
                    let _ = st2.docker.start(&s2, false).await;
                });
            }
        }
    });

    let router = build_router(state);
    let listener = TcpListener::bind(addr).await.expect("bind address");
    println!("ZimaMC Rust backend v{VERSION} listening on http://{addr}");
    axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>())
        .await
        .expect("serve");
}
