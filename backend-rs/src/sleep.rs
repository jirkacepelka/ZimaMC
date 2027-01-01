use std::{
    collections::HashMap,
    sync::{Arc, RwLock},
};
use serde_json::json;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
};

/// Lightweight Minecraft TCP proxy listener held while a server is auto-sleeping.
/// - Responds to Minecraft Server List Ping (status) with a friendly "Sleeping — connect to wake" MOTD.
/// - On actual Login handshake (`next_state == 2`), sends a friendly disconnect message and triggers `on_wake()`.
pub struct SleepManager {
    handles: RwLock<HashMap<String, watch::Sender<bool>>>,
}

impl SleepManager {
    pub fn new() -> Self {
        Self {
            handles: RwLock::new(HashMap::new()),
        }
    }

    pub fn is_sleeping(&self, id: &str) -> bool {
        self.handles.read().unwrap().contains_key(id)
    }

    pub fn stop_listener(&self, id: &str) {
        if let Some(tx) = self.handles.write().unwrap().remove(id) {
            let _ = tx.send(true);
        }
    }

    pub fn start_listener<F>(&self, id: String, port: u16, motd: String, version: String, on_wake: F)
    where
        F: Fn() + Send + Sync + 'static,
    {
        self.stop_listener(&id);
        let (tx, mut rx) = watch::channel(false);
        self.handles.write().unwrap().insert(id.clone(), tx);
        let wake_cb = Arc::new(on_wake);
        tokio::spawn(async move {
            let Ok(listener) = TcpListener::bind(("0.0.0.0", port)).await else {
                return;
            };
            loop {
                tokio::select! {
                    _ = rx.changed() => break,
                    res = listener.accept() => {
                        let Ok((stream, _)) = res else { break };
                        let m = motd.clone();
                        let v = version.clone();
                        let cb = wake_cb.clone();
                        let mut woke = false;
                        if handle_mc_client(stream, &m, &v).await {
                            woke = true;
                        }
                        if woke {
                            drop(listener);
                            cb();
                            break;
                        }
                    }
                }
            }
        });
    }
}

fn encode_varint(mut v: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(5);
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
    out
}

async fn read_varint(s: &mut TcpStream) -> Option<u32> {
    let mut num = 0u32;
    let mut shift = 0;
    for _ in 0..5 {
        let b = s.read_u8().await.ok()?;
        num |= ((b & 0x7f) as u32) << shift;
        if (b & 0x80) == 0 {
            return Some(num);
        }
        shift += 7;
    }
    None
}

async fn send_packet(s: &mut TcpStream, packet_id: u32, payload: &[u8]) {
    let id_bytes = encode_varint(packet_id);
    let len = encode_varint((id_bytes.len() + payload.len()) as u32);
    let _ = s.write_all(&len).await;
    let _ = s.write_all(&id_bytes).await;
    let _ = s.write_all(payload).await;
    let _ = s.flush().await;
}

/// Returns `true` if the client attempted to log in (triggering server wake-up).
async fn handle_mc_client(mut s: TcpStream, motd: &str, version: &str) -> bool {
    let Some(pkt_len) = read_varint(&mut s).await else { return false };
    if pkt_len == 0 || pkt_len > 4096 {
        return false;
    }
    let mut buf = vec![0u8; pkt_len as usize];
    if s.read_exact(&mut buf).await.is_err() {
        return false;
    }
    // Handshake packet (id 0x00): varint protocol, string host, u16 port, varint next_state (1=status, 2=login)
    let next_state = *buf.last().unwrap_or(&0);
    if next_state == 1 {
        let status = json!({
            "version": { "name": format!("ZimaMC {version}"), "protocol": 767 },
            "players": { "max": 0, "online": 0 },
            "description": { "text": format!("🌙 {motd} — Sleeping (connect to wake up)") },
        })
        .to_string();
        let sb = status.as_bytes();
        let mut payload = encode_varint(sb.len() as u32);
        payload.extend_from_slice(sb);
        // Wait briefly for status request (0x00)
        if let Some(l) = read_varint(&mut s).await {
            let mut tmp = vec![0u8; l.min(64) as usize];
            let _ = s.read_exact(&mut tmp).await;
        }
        send_packet(&mut s, 0x00, &payload).await;
        // Echo ping (0x01) if sent
        if let Some(l) = read_varint(&mut s).await {
            if l == 9 {
                let mut ping = [0u8; 9];
                if s.read_exact(&mut ping).await.is_ok() && ping[0] == 0x01 {
                    send_packet(&mut s, 0x01, &ping[1..]).await;
                }
            }
        }
        return false;
    } else if next_state == 2 {
        let msg = json!({ "text": "🌙 Server is waking up! Please reconnect in ~20 seconds." }).to_string();
        let mb = msg.as_bytes();
        let mut payload = encode_varint(mb.len() as u32);
        payload.extend_from_slice(mb);
        send_packet(&mut s, 0x00, &payload).await;
        return true;
    }
    false
}
