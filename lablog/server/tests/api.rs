use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::FixedOffset;
use http_body_util::BodyExt;
use lablog_server::{build_app, store::sha256_hex, Config};
use serde_json::{json, Value};
use tower::ServiceExt;

const USER: &str = "%ED%99%8D%EA%B8%B8%EB%8F%99"; // 홍길동

fn app(dir: &std::path::Path) -> Router {
    let master_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../data/master");
    build_app(&Config {
        data_dir: dir.into(),
        web_dir: None,
        master_dir: Some(master_dir),
        tz: FixedOffset::east_opt(9 * 3600).unwrap(),
    })
    .unwrap()
}

async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri).header("x-lablog-user", USER);
    let body = match body {
        Some(v) => {
            req = req.header("content-type", "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into())))
}

async fn post_event(app: &Router, meta: Value, file: Option<(&str, &[u8])>) -> (StatusCode, Value) {
    let boundary = "XLABLOGX";
    let mut body = Vec::new();
    body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"meta\"\r\n\r\n{meta}\r\n").as_bytes());
    if let Some((name, bytes)) = file {
        body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: image/jpeg\r\n\r\n").as_bytes());
        body.extend(bytes);
        body.extend(b"\r\n");
    }
    body.extend(format!("--{boundary}--\r\n").as_bytes());
    let req = Request::post("/api/events")
        .header("x-lablog-user", USER)
        .header("content-type", format!("multipart/form-data; boundary={boundary}"))
        .body(Body::from(body))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn full_notebook_lifecycle() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path());

    // 실험 생성 (오프라인 클라이언트 ID 사용, 재전송 시 멱등)
    let new = json!({ "id": "exp-1", "title": "핵산 추출", "purpose": "검체 핵산 추출 및 정량" });
    let (s, exp) = call(&app, "POST", "/api/experiments", Some(new.clone())).await;
    assert_eq!(s, StatusCode::CREATED);
    assert_eq!(exp["created_by"], "홍길동");
    let (s, _) = call(&app, "POST", "/api/experiments", Some(new)).await;
    assert_eq!(s, StatusCode::OK);

    // 사진 원본 + 클라이언트 해시
    let photo = b"\xff\xd8fake-jpeg-reagent-label";
    let sha = sha256_hex(photo);
    let meta = json!({ "id": "ev-1", "experiment_id": "exp-1", "kind": "photo", "text": "시약명 및 Lot 번호 촬영",
                       "captured_at": "2026-11-24T09:10:00+09:00", "sha256": sha });
    let (s, ev) = post_event(&app, meta.clone(), Some(("reagent.jpg", photo))).await;
    assert_eq!(s, StatusCode::CREATED, "{ev}");
    assert_eq!(ev["file"]["sha256"], sha);
    assert_eq!(ev["captured_at"], "2026-11-24T09:10:00+09:00");
    assert_ne!(ev["received_at"], ev["captured_at"]);
    // 같은 기록 재전송 → 중복 생성 없음
    let (s, _) = post_event(&app, meta, Some(("reagent.jpg", photo))).await;
    assert_eq!(s, StatusCode::OK);

    // 전송 중 손상(해시 불일치)은 거부
    let bad = json!({ "id": "ev-bad", "experiment_id": "exp-1", "kind": "photo", "sha256": "00".repeat(32) });
    let (s, _) = post_event(&app, bad, Some(("x.jpg", b"corrupted"))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // 원본 파일 조회·무결성 확인
    let (s, v) = call(&app, "GET", &format!("/api/files/{sha}/verify"), None).await;
    assert_eq!((s, v["intact"].clone()), (StatusCode::OK, json!(true)));

    for (id, kind, t, text, origin) in [
        ("ev-2", "voice", "10:20", "오늘 12개 샘플 진행했고 3번 샘플은 양이 좀 적었어.", "stt"),
        ("ev-3", "photo", "11:30", "측정값 3.2 ng/µL", "ocr"),
        ("ev-4", "memo", "14:00", "3번은 내일 다시 확인", "typed"),
    ] {
        let meta = json!({ "id": id, "experiment_id": "exp-1", "kind": kind, "text": text, "text_origin": origin,
                           "captured_at": format!("2026-11-24T{t}:00+09:00") });
        assert_eq!(post_event(&app, meta, None).await.0, StatusCode::CREATED);
    }

    // 귀속 미정 기록 → 임시 보관함 → 실험으로 이동
    let meta = json!({ "id": "ev-5", "kind": "memo", "text": "피펫 팁 교체", "captured_at": "2026-11-24T12:00:00+09:00" });
    post_event(&app, meta, None).await;
    let (_, inbox) = call(&app, "GET", "/api/inbox", None).await;
    assert_eq!(inbox.as_array().unwrap().len(), 1);
    let (s, _) = call(&app, "PATCH", "/api/events/ev-5", Some(json!({ "experiment_id": "exp-1" }))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, inbox) = call(&app, "GET", "/api/inbox", None).await;
    assert!(inbox.as_array().unwrap().is_empty());

    // 철회는 사유 필수, 삭제되지 않고 표시만
    let (s, _) = call(&app, "POST", "/api/events/ev-5/retract", Some(json!({ "reason": " " }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, r) = call(&app, "POST", "/api/events/ev-5/retract", Some(json!({ "reason": "다른 실험 기록" }))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(r["retracted_at"].is_string());

    // AI 초안
    let (s, draft) = call(&app, "POST", "/api/experiments/exp-1/draft", None).await;
    assert_eq!(s, StatusCode::CREATED, "{draft}");
    assert_eq!(draft["origin"], "ai");
    assert_eq!(draft["version"], 1);
    let text = draft["content"].to_string();
    assert!(text.contains("총 12개 검체를 대상으로 실험을 진행함."));
    assert!(text.contains("3.2 ng/µL는 어느 검체의 측정값인가요?"));
    assert!(!text.contains("피펫 팁"), "철회된 기록은 초안에서 제외");

    // 근거 없는 AI 문장을 끼워 넣은 수정본은 거부
    let mut content = draft["content"].clone();
    content["sections"][0]["sentences"].as_array_mut().unwrap()
        .push(json!({ "text": "결과가 매우 좋았음", "sources": [], "origin": "ai" }));
    let (s, _) = call(&app, "POST", "/api/experiments/exp-1/revisions", Some(json!({ "content": content }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // 연구자 수정본 (질문에 답하고 문장 보완)
    let mut content = draft["content"].clone();
    content["sections"][0]["sentences"].as_array_mut().unwrap()
        .push(json!({ "text": "3.2 ng/µL는 검체 3번의 Qubit 측정값임", "sources": ["ev-3"], "origin": "researcher" }));
    let (s, rev2) = call(&app, "POST", "/api/experiments/exp-1/revisions",
        Some(json!({ "content": content, "parent_id": draft["id"] }))).await;
    assert_eq!(s, StatusCode::CREATED, "{rev2}");
    assert_eq!(rev2["version"], 2);

    // 이전 리비전은 확정 불가, 최신만 확정
    let (s, _) = call(&app, "POST", &format!("/api/revisions/{}/finalize", draft["id"].as_str().unwrap()),
        Some(json!({ "signer": "홍길동" }))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, fin) = call(&app, "POST", &format!("/api/revisions/{}/finalize", rev2["id"].as_str().unwrap()),
        Some(json!({ "signer": "홍길동" }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(fin["status"], "final");

    // 확정 후에는 잠김
    let meta = json!({ "id": "ev-late", "experiment_id": "exp-1", "kind": "memo", "text": "늦은 메모" });
    assert_eq!(post_event(&app, meta, None).await.0, StatusCode::CONFLICT);
    let (s, _) = call(&app, "POST", "/api/experiments/exp-1/draft", None).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = call(&app, "POST", "/api/events/ev-2/retract", Some(json!({ "reason": "x" }))).await;
    assert_eq!(s, StatusCode::CONFLICT);

    // 문서 출력
    let (s, md) = call(&app, "GET", "/api/experiments/exp-1/export.md", None).await;
    assert_eq!(s, StatusCode::OK);
    let md = md.as_str().unwrap();
    assert!(md.contains("# 실험일지 — 핵산 추출"));
    assert!(md.contains("| 확정(서명) | 홍길동"));
    assert!(md.contains("◆ 3.2 ng/µL는 검체 3번의 Qubit 측정값임 [E3]"), "{md}");
    assert!(md.contains(&sha));
    assert!(md.contains("감사 로그 해시 체인 검증: 정상"));

    // 감사 로그
    let (_, v) = call(&app, "GET", "/api/audit/verify", None).await;
    assert_eq!(v["intact"], true);
    let (_, log) = call(&app, "GET", "/api/audit?entity_id=ev-5", None).await;
    let actions: Vec<&str> = log.as_array().unwrap().iter().map(|e| e["action"].as_str().unwrap()).collect();
    assert_eq!(actions, ["event.create", "event.assign", "event.retract"]);
}

#[tokio::test]
async fn audit_chain_detects_tampering() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path());
    for i in 0..3 {
        call(&app, "POST", "/api/experiments", Some(json!({ "title": format!("실험 {i}") }))).await;
    }
    let (_, v) = call(&app, "GET", "/api/audit/verify", None).await;
    assert_eq!((v["intact"].clone(), v["entries"].clone()), (json!(true), json!(3)));

    // DB를 직접 열어 감사 기록을 조작
    let conn = rusqlite::Connection::open(dir.path().join("lablog.sqlite3")).unwrap();
    conn.execute("UPDATE audit_log SET actor = '다른사람' WHERE seq = 2", []).unwrap();
    drop(conn);

    let (_, v) = call(&app, "GET", "/api/audit/verify", None).await;
    assert_eq!(v["intact"], false);
    assert_eq!(v["first_broken_seq"], 2);
}

/// 에볼라 유전자검출검사 시나리오: 환자·검체 등록 → 검사방법 선택 시 감염병·SOP·시약·장비가
/// 기준정보(data/master/*.json)에서 자동으로 연결되는지, AI 초안에 그 맥락이 반영되는지 확인한다.
#[tokio::test]
async fn diagnostic_workflow_links_disease_sop_and_reagent() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path());

    let (s, bundle) = call(&app, "GET", "/api/master/workflow/tm-ebola-realstar", None).await;
    assert_eq!(s, StatusCode::OK, "{bundle}");
    assert_eq!(bundle["sop"]["id"], "sop-ebola-test-v1");
    assert_eq!(bundle["required_forms"].as_array().unwrap().len(), 2);

    let (s, patient) = call(&app, "POST", "/api/patients", Some(json!({ "internal_no": "P-0001" }))).await;
    assert_eq!(s, StatusCode::CREATED, "{patient}");

    let (s, specimen) = call(
        &app, "POST", "/api/specimens",
        Some(json!({ "patient_id": patient["id"], "org_specimen_no": "S-0001", "specimen_type": "혈액" })),
    ).await;
    assert_eq!(s, StatusCode::CREATED, "{specimen}");

    let (s, lot) = call(
        &app, "POST", "/api/reagent-lots",
        Some(json!({ "product_id": "rp-realstar-filo", "lot_no": "LOT-2026-01", "expiry_date": "2027-01-01" })),
    ).await;
    assert_eq!(s, StatusCode::CREATED, "{lot}");

    let (s, exp) = call(
        &app, "POST", "/api/experiments",
        Some(json!({
            "title": "에볼라 유전자검출검사", "specimen_id": specimen["id"], "test_method_id": "tm-ebola-realstar",
            "reagent_lot_id": lot["id"], "equipment_id": "eq-pcr-01",
        })),
    ).await;
    assert_eq!(s, StatusCode::CREATED, "{exp}");
    // Dynamic Workflow Engine이 검사방법으로부터 감염병과 workflow_version을 자동으로 채운다.
    assert_eq!(exp["disease_id"], "dis-ebola");
    assert_eq!(exp["workflow_version"], 1);

    // 감염병에 속하지 않는 검사방법을 잘못 지정하면 거부한다.
    let (s, _) = call(
        &app, "POST", "/api/experiments",
        Some(json!({ "title": "x", "test_method_id": "tm-ebola-realstar", "disease_id": "dis-other" })),
    ).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let meta = json!({
        "id": "ev-ct", "experiment_id": exp["id"], "kind": "measurement", "form_field_key": "pcr_result.ct_value",
        "measurement": { "value": 18.4, "unit": "Ct" }, "captured_at": "2026-11-24T10:00:00+09:00",
    });
    let (s, _) = post_event(&app, meta, None).await;
    assert_eq!(s, StatusCode::CREATED);

    let (s, rev) = call(&app, "POST", &format!("/api/experiments/{}/draft", exp["id"].as_str().unwrap()), None).await;
    assert_eq!(s, StatusCode::CREATED, "{rev}");
    let overview = rev["content"]["sections"][0]["sentences"].as_array().unwrap();
    let overview_text: Vec<&str> = overview.iter().map(|s| s["text"].as_str().unwrap()).collect();
    assert!(overview_text.iter().any(|t| t.contains("대상 감염병: 에볼라바이러스병")), "{overview_text:?}");
    assert!(overview_text.iter().any(|t| t.contains("적용 SOP")), "{overview_text:?}");
    assert!(overview_text.iter().any(|t| t.contains("사용 시약") && t.contains("LOT-2026-01")), "{overview_text:?}");
}

#[tokio::test]
async fn rejects_bad_input() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path());
    let (s, _) = call(&app, "POST", "/api/experiments", Some(json!({ "title": "  " }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&app, "POST", "/api/experiments", Some(json!({ "id": "../etc", "title": "x" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(post_event(&app, json!({ "id": "e", "kind": "memo", "text": "" }), None).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(post_event(&app, json!({ "id": "e", "kind": "video", "text": "x" }), None).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(post_event(&app, json!({ "id": "e", "kind": "memo", "text": "x", "experiment_id": "nope" }), None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(post_event(&app, json!({ "id": "e", "kind": "memo", "text": "x", "captured_at": "어제" }), None).await.0, StatusCode::BAD_REQUEST);
    let (s, _) = call(&app, "GET", "/api/files/zz", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}
