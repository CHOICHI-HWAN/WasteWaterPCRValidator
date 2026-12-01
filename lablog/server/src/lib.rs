//! LabLog AI — 스마트 실험일지 MVP 서버.

pub mod api;
pub mod draft;
pub mod error;
pub mod export;
pub mod master_data;
pub mod models;
pub mod store;

use std::path::Path;
use std::sync::Arc;

use axum::Router;
use chrono::FixedOffset;
use tower_http::services::{ServeDir, ServeFile};

pub use api::AppState;

pub struct Config {
    pub data_dir: std::path::PathBuf,
    pub web_dir: Option<std::path::PathBuf>,
    pub master_dir: Option<std::path::PathBuf>,
    pub tz: FixedOffset,
}

pub fn build_app(cfg: &Config) -> error::AppResult<Router> {
    let store = store::Store::open(&cfg.data_dir)?;
    let master_dir = cfg.master_dir.clone().unwrap_or_else(|| std::path::PathBuf::from("data/master"));
    let master = master_data::MasterData::load(&master_dir)?;
    let state = Arc::new(AppState {
        store,
        master,
        interpreter: Box::new(draft::RuleBasedInterpreter { tz: cfg.tz }),
        tz: cfg.tz,
    });
    let mut app = api::router(state);
    if let Some(web) = cfg.web_dir.as_deref().filter(|p| p.join("index.html").exists()) {
        app = app.fallback_service(ServeDir::new(web).fallback(ServeFile::new(web.join("index.html"))));
    }
    Ok(app)
}

/// "+09:00" 형식의 UTC 오프셋을 해석한다.
pub fn parse_offset(s: &str) -> Option<FixedOffset> {
    let s = s.trim();
    let (sign, rest) = match s.as_bytes().first()? {
        b'+' => (1, &s[1..]),
        b'-' => (-1, &s[1..]),
        _ => (1, s),
    };
    let (h, m) = rest.split_once(':').unwrap_or((rest, "0"));
    let secs = h.parse::<i32>().ok()? * 3600 + m.parse::<i32>().ok()? * 60;
    FixedOffset::east_opt(sign * secs)
}

pub fn default_web_dir() -> Option<std::path::PathBuf> {
    ["web", "../web"].iter().map(Path::new).find(|p| p.join("index.html").exists()).map(Path::to_path_buf)
}

pub fn default_master_dir() -> Option<std::path::PathBuf> {
    ["data/master", "../data/master"].iter().map(Path::new).find(|p| p.exists()).map(Path::to_path_buf)
}
