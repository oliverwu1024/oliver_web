use desk_server::boxes::Key;
use desk_server::candles::Prices;
use desk_server::store::{Place, Store};
use desk_server::web::{App, router};
use std::env;
use std::error::Error;
use std::net::{Ipv4Addr, SocketAddr};

fn setting(name: &str) -> Option<String> {
    env::var(name).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

fn need(name: &str) -> Result<String, Box<dyn Error>> {
    setting(name).ok_or_else(|| format!("{name} is not set").into())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let secret = need("DESK_SERVER_SECRET")?;
    if secret.len() < 32 {
        return Err("DESK_SERVER_SECRET must be at least 32 characters".into());
    }
    let place = match (setting("UPSTASH_REDIS_REST_URL"), setting("UPSTASH_REDIS_REST_TOKEN")) {
        (Some(url), Some(token)) => Place::Upstash { url, token },
        (None, None) => Place::Folder(need("DESK_DATA_DIR")?.into()),
        _ => return Err("Set both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, or neither".into()),
    };
    let app = App {
        prices: Prices::new(setting("TWELVEDATA_API_KEY"))?,
        store: Store::new(place, Key::parse(&need("DATA_ENCRYPTION_KEY")?)?)?,
        secret,
    };

    // A host that sets PORT expects us to be reachable. Otherwise stay on this computer.
    let (ip, port) = match setting("PORT") {
        Some(p) => (Ipv4Addr::UNSPECIFIED, p.parse()?),
        None => (Ipv4Addr::LOCALHOST, 8080),
    };
    let listener = tokio::net::TcpListener::bind(SocketAddr::from((ip, port))).await?;
    println!("Listening on {}", listener.local_addr()?);
    let stop = async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            Some(_) = async { match &mut term { Some(t) => t.recv().await, None => std::future::pending().await } } => {}
        }
    };
    axum::serve(listener, router(app)).with_graceful_shutdown(stop).await?;
    Ok(())
}
