use desk_server::ai::Claude;
use desk_server::boxes::Key;
use desk_server::candles::Prices;
use desk_server::net::Net;
use desk_server::store::{Place, Store};
use desk_server::web::{App, router, setting};
use std::error::Error;
use std::net::{Ipv4Addr, SocketAddr};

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
        prices: Prices::new()?,
        store: Store::new(place, Key::parse(&need("DATA_ENCRYPTION_KEY")?)?)?,
        net: Net::new()?,
        claude: setting("ANTHROPIC_API_KEY").map(|key| {
            let mut claude = Claude::new(key);
            // For trying things out: a pretend Claude, on this computer and nowhere else.
            if let Some(host) = setting("CLAUDE_TEST_HOST").filter(|h| h.starts_with("http://127.0.0.1:")) {
                claude.host = host;
            }
            claude
        }),
        writing: Default::default(),
        wallets: Default::default(),
        telegram_token: setting("TELEGRAM_BOT_TOKEN"),
        // Only ever on this computer, because messages carry the bot's token.
        telegram_host: setting("TELEGRAM_TEST_HOST").filter(|h| h.starts_with("http://127.0.0.1:")),
        github_secret: setting("AUTH_GITHUB_SECRET"),
        github_host: setting("GITHUB_TEST_HOST").filter(|h| h.starts_with("http://127.0.0.1:")),
        signing_in: Default::default(),
        told: Default::default(),
        secret,
    };
    app.load_settings().await;
    println!("Saved data: {}", if app.store.check_writable().await { "can be changed" } else { "read only" });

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
