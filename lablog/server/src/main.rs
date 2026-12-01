use std::net::SocketAddr;

use lablog_server::{build_app, default_master_dir, default_web_dir, parse_offset, Config};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,tower_http=info".into()))
        .init();

    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let cfg = Config {
        data_dir: env("LABLOG_DATA_DIR").unwrap_or_else(|| "./lablog-data".into()).into(),
        web_dir: env("LABLOG_WEB_DIR").map(Into::into).or_else(default_web_dir),
        master_dir: env("LABLOG_MASTER_DIR").map(Into::into).or_else(default_master_dir),
        tz: parse_offset(&env("LABLOG_TZ_OFFSET").unwrap_or_else(|| "+09:00".into())).expect("LABLOG_TZ_OFFSET 형식 오류 (예: +09:00)"),
    };
    // 기본값은 이 컴퓨터에서만 접속 가능. 실험실 내부망에서 쓰려면 LABLOG_ADDR=0.0.0.0:8080
    let addr: SocketAddr = env("LABLOG_ADDR").unwrap_or_else(|| "127.0.0.1:8080".into()).parse().expect("LABLOG_ADDR 형식 오류");

    let app = build_app(&cfg).expect("서버 초기화 실패").layer(TraceLayer::new_for_http());
    tracing::info!("LabLog AI 서버 시작: http://{addr}  (데이터: {})", cfg.data_dir.display());
    if cfg.web_dir.is_none() {
        tracing::warn!("웹 앱 폴더를 찾지 못했습니다. API만 제공합니다. (LABLOG_WEB_DIR 설정)");
    }
    let listener = tokio::net::TcpListener::bind(addr).await.expect("포트 바인딩 실패");
    axum::serve(listener, app).await.expect("서버 오류");
}
