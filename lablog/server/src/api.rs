use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::FixedOffset;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::draft::{validate_sources, Interpreter};
use crate::error::{AppError, AppResult};
use crate::master_data::MasterData;
use crate::models::*;
use crate::store::{now, NewEvent, NewFile, Store};

pub struct AppState {
    pub store: Store,
    pub master: MasterData,
    pub interpreter: Box<dyn Interpreter>,
    pub tz: FixedOffset,
}

pub type Shared = Arc<AppState>;

pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/api/health", get(|| async { Json(json!({ "ok": true, "time": now() })) }))
        .route("/api/snapshot", get(snapshot))
        .route("/api/master", get(master_data))
        .route("/api/master/workflow/{test_method_id}", get(workflow_bundle))
        .route("/api/patients", get(list_patients).post(create_patient))
        .route("/api/specimens", get(list_specimens).post(create_specimen))
        .route("/api/reagent-lots", get(list_reagent_lots).post(create_reagent_lot))
        .route("/api/experiments", get(list_experiments).post(create_experiment))
        .route("/api/experiments/{id}", get(get_experiment).patch(update_experiment))
        .route("/api/experiments/{id}/draft", post(generate_draft))
        .route("/api/experiments/{id}/revisions", get(list_revisions).post(save_revision))
        .route("/api/experiments/{id}/export.md", get(export_markdown))
        .route("/api/revisions/{id}/finalize", post(finalize_revision))
        .route("/api/inbox", get(inbox))
        .route("/api/events", post(create_event))
        .route("/api/events/{id}", patch(assign_event))
        .route("/api/events/{id}/retract", post(retract_event))
        .route("/api/files/{sha}", get(get_file))
        .route("/api/files/{sha}/verify", get(verify_file))
        .route("/api/audit", get(audit_log))
        .route("/api/audit/verify", get(verify_audit))
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(state)
}

async fn master_data(State(st): State<Shared>) -> Json<Value> {
    Json(json!({
        "diseases": st.master.diseases,
        "test_methods": st.master.test_methods,
        "sop_documents": st.master.sop_documents,
        "workflow_templates": st.master.workflow_templates,
        "form_templates": st.master.form_templates,
        "reagent_products": st.master.reagent_products,
        "equipment": st.master.equipment,
        "regulatory_notices": st.master.regulatory_notices,
        "diagnostic_criteria": st.master.diagnostic_criteria,
    }))
}

/// 검사방법을 선택하면 Dynamic Workflow Engine이 SOP·필요 양식·승인시약·장비를 한 번에 돌려준다.
async fn workflow_bundle(State(st): State<Shared>, Path(test_method_id): Path<String>) -> AppResult<Json<Value>> {
    let bundle = st.master.workflow_bundle(&test_method_id)?;
    Ok(Json(json!({
        "test_method": bundle.test_method,
        "workflow": bundle.workflow,
        "sop": bundle.sop,
        "required_forms": bundle.required_forms,
        "related_forms": bundle.related_forms,
        "approved_reagents": bundle.approved_reagents,
        "equipment": bundle.equipment,
    })))
}

#[derive(Deserialize)]
struct NewPatientBody {
    id: Option<String>,
    internal_no: String,
}

async fn list_patients(State(st): State<Shared>) -> AppResult<Json<Vec<Patient>>> {
    blocking(move || Ok(Json(st.store.list_patients()?))).await
}

async fn create_patient(
    State(st): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<NewPatientBody>,
) -> AppResult<(StatusCode, Json<Patient>)> {
    let who = actor(&headers);
    blocking(move || {
        let p = st.store.create_patient(NewPatient { id: body.id, internal_no: body.internal_no }, &who)?;
        Ok((StatusCode::CREATED, Json(p)))
    })
    .await
}

#[derive(Deserialize)]
struct SpecimenQuery {
    patient_id: Option<String>,
}

async fn list_specimens(State(st): State<Shared>, Query(q): Query<SpecimenQuery>) -> AppResult<Json<Vec<Specimen>>> {
    blocking(move || Ok(Json(st.store.list_specimens(q.patient_id.as_deref())?))).await
}

async fn create_specimen(
    State(st): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<NewSpecimen>,
) -> AppResult<(StatusCode, Json<Specimen>)> {
    let who = actor(&headers);
    blocking(move || Ok((StatusCode::CREATED, Json(st.store.create_specimen(body, &who)?)))).await
}

#[derive(Deserialize)]
struct ReagentLotQuery {
    product_id: Option<String>,
}

async fn list_reagent_lots(State(st): State<Shared>, Query(q): Query<ReagentLotQuery>) -> AppResult<Json<Vec<ReagentLot>>> {
    blocking(move || Ok(Json(st.store.list_reagent_lots(q.product_id.as_deref())?))).await
}

async fn create_reagent_lot(
    State(st): State<Shared>,
    headers: HeaderMap,
    Json(body): Json<NewReagentLot>,
) -> AppResult<(StatusCode, Json<ReagentLot>)> {
    let who = actor(&headers);
    blocking(move || Ok((StatusCode::CREATED, Json(st.store.create_reagent_lot(body, &who)?)))).await
}

/// 검사(experiment)에 연결된 기준정보를 사람이 읽을 수 있는 `WorkflowContext`로 조인한다.
/// 감염병/검사방법이 아직 지정되지 않은(레거시) 검사에는 `None`을 돌려주며, 초안 생성기는
/// 그 경우 "검사 등록 정보를 확인해 달라"는 질문만 남기고 나머지는 평소처럼 동작한다.
fn build_workflow_context(st: &AppState, exp: &Experiment) -> AppResult<Option<WorkflowContext>> {
    let Some(test_method_id) = exp.test_method_id.as_deref() else { return Ok(None) };
    let bundle = st.master.workflow_bundle(test_method_id)?;
    let disease_name = st.master.diseases.iter().find(|d| d.id == bundle.test_method.disease_id).map(|d| d.name.clone());
    let (reagent_product_name, reagent_lot_no, reagent_lot_expiry) = match &exp.reagent_lot_id {
        Some(lot_id) => {
            let lot = st.store.get_reagent_lot(lot_id)?;
            let product = bundle.approved_reagents.iter().find(|p| p.id == lot.product_id).map(|p| p.name.clone());
            (product, Some(lot.lot_no), Some(lot.expiry_date))
        }
        None => (None, None, None),
    };
    let equipment_name = exp.equipment_id.as_deref().and_then(|id| bundle.equipment.iter().find(|e| e.id == id)).map(|e| e.name.clone());
    Ok(Some(WorkflowContext {
        disease_name,
        test_method_name: Some(bundle.test_method.name.clone()),
        sop_title: Some(bundle.sop.title.clone()),
        sop_revision: Some(bundle.sop.revision_no.clone()),
        reagent_product_name,
        reagent_lot_no,
        reagent_lot_expiry,
        equipment_name,
    }))
}

/// 작성자. MVP에서는 클라이언트가 보낸 이름(퍼센트 인코딩)을 사용한다.
/// 4단계(기관용)에서 인증·권한 체계로 대체한다.
fn actor(headers: &HeaderMap) -> String {
    headers
        .get("x-lablog-user")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "익명".into())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Internal(e.to_string()))?
}

async fn snapshot(State(st): State<Shared>) -> AppResult<Json<Value>> {
    blocking(move || {
        Ok(Json(json!({
            "experiments": st.store.list_experiments()?,
            "events": st.store.list_all_events()?,
            "server_time": now(),
        })))
    })
    .await
}

async fn list_experiments(State(st): State<Shared>) -> AppResult<Json<Vec<Experiment>>> {
    blocking(move || Ok(Json(st.store.list_experiments()?))).await
}

async fn create_experiment(
    State(st): State<Shared>,
    headers: HeaderMap,
    Json(mut body): Json<NewExperiment>,
) -> AppResult<(StatusCode, Json<Experiment>)> {
    let who = actor(&headers);
    blocking(move || {
        // Dynamic Workflow Engine: 검사방법을 지정했다면 기관 승인 여부와 workflow_version을 검증·고정한다.
        if let Some(test_method_id) = &body.test_method_id {
            let bundle = st.master.workflow_bundle(test_method_id)?;
            if let Some(disease_id) = &body.disease_id {
                if disease_id != &bundle.test_method.disease_id {
                    return Err(AppError::BadRequest("선택한 검사방법이 해당 감염병에 속하지 않습니다".into()));
                }
            }
            body.disease_id = Some(bundle.test_method.disease_id.clone());
            body.workflow_version = Some(bundle.workflow.version);
        }
        let (exp, created) = st.store.create_experiment(body, &who)?;
        Ok((if created { StatusCode::CREATED } else { StatusCode::OK }, Json(exp)))
    })
    .await
}

async fn get_experiment(State(st): State<Shared>, Path(id): Path<String>) -> AppResult<Json<Value>> {
    blocking(move || {
        Ok(Json(json!({
            "experiment": st.store.get_experiment(&id)?,
            "events": st.store.list_events(Some(&id), true)?,
            "revisions": st.store.list_revisions(&id)?,
        })))
    })
    .await
}

#[derive(Deserialize)]
struct StatusBody {
    status: String,
}

async fn update_experiment(
    State(st): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<StatusBody>,
) -> AppResult<Json<Experiment>> {
    let who = actor(&headers);
    blocking(move || Ok(Json(st.store.set_experiment_status(&id, &body.status, &who)?))).await
}

async fn inbox(State(st): State<Shared>) -> AppResult<Json<Vec<Event>>> {
    blocking(move || Ok(Json(st.store.list_events(None, false)?))).await
}

#[derive(Deserialize)]
struct EventMeta {
    id: String,
    experiment_id: Option<String>,
    kind: String,
    text: Option<String>,
    text_origin: Option<String>,
    measurement: Option<Measurement>,
    form_field_key: Option<String>,
    captured_at: Option<String>,
    sha256: Option<String>,
}

/// multipart: `meta`(JSON) + 선택적 `file`
async fn create_event(
    State(st): State<Shared>,
    headers: HeaderMap,
    mut mp: Multipart,
) -> AppResult<(StatusCode, Json<Event>)> {
    let who = actor(&headers);
    let mut meta: Option<EventMeta> = None;
    let mut file: Option<(Vec<u8>, Option<String>, Option<String>)> = None;
    while let Some(field) = mp.next_field().await.map_err(|e| AppError::BadRequest(e.to_string()))? {
        match field.name() {
            Some("meta") => {
                let text = field.text().await.map_err(|e| AppError::BadRequest(e.to_string()))?;
                meta = Some(serde_json::from_str(&text).map_err(|e| AppError::BadRequest(format!("meta: {e}")))?);
            }
            Some("file") => {
                let name = field.file_name().map(str::to_string);
                let mime = field.content_type().map(str::to_string);
                let bytes = field.bytes().await.map_err(|e| AppError::BadRequest(e.to_string()))?;
                file = Some((bytes.to_vec(), name, mime));
            }
            _ => {}
        }
    }
    let meta = meta.ok_or_else(|| AppError::BadRequest("meta 필드가 없습니다".into()))?;
    let kind = EventKind::parse(&meta.kind).ok_or_else(|| AppError::BadRequest(format!("알 수 없는 기록 유형: {}", meta.kind)))?;
    let text_origin = match meta.text_origin.as_deref() {
        None => TextOrigin::Typed,
        Some(o) => TextOrigin::parse(o).ok_or_else(|| AppError::BadRequest(format!("알 수 없는 텍스트 출처: {o}")))?,
    };
    let captured_at = match meta.captured_at {
        Some(t) => {
            chrono::DateTime::parse_from_rfc3339(&t).map_err(|_| AppError::BadRequest(format!("잘못된 시각: {t}")))?;
            t
        }
        None => now(),
    };
    let new = NewEvent {
        id: meta.id,
        experiment_id: meta.experiment_id.filter(|s| !s.is_empty()),
        kind,
        text: meta.text.filter(|t| !t.trim().is_empty()),
        text_origin,
        measurement: meta.measurement,
        form_field_key: meta.form_field_key,
        captured_at,
        author: who,
        file: file.map(|(bytes, name, mime)| NewFile { bytes, name, mime, client_sha256: meta.sha256 }),
    };
    blocking(move || {
        let (ev, created) = st.store.create_event(new)?;
        Ok((if created { StatusCode::CREATED } else { StatusCode::OK }, Json(ev)))
    })
    .await
}

#[derive(Deserialize)]
struct AssignBody {
    experiment_id: Option<String>,
}

async fn assign_event(
    State(st): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<AssignBody>,
) -> AppResult<Json<Event>> {
    let who = actor(&headers);
    blocking(move || {
        let target = body.experiment_id.filter(|s| !s.is_empty());
        Ok(Json(st.store.assign_event(&id, target.as_deref(), &who)?))
    })
    .await
}

#[derive(Deserialize)]
struct RetractBody {
    reason: String,
}

async fn retract_event(
    State(st): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<RetractBody>,
) -> AppResult<Json<Event>> {
    let who = actor(&headers);
    blocking(move || Ok(Json(st.store.retract_event(&id, &body.reason, &who)?))).await
}

async fn get_file(State(st): State<Shared>, Path(sha): Path<String>) -> AppResult<Response> {
    let (bytes, mime) = blocking(move || st.store.read_blob(&sha)).await?;
    Ok((
        [
            (header::CONTENT_TYPE, mime.unwrap_or_else(|| "application/octet-stream".into())),
            (header::CACHE_CONTROL, "private, max-age=31536000, immutable".into()),
        ],
        bytes,
    )
        .into_response())
}

async fn verify_file(State(st): State<Shared>, Path(sha): Path<String>) -> AppResult<Json<Value>> {
    blocking(move || {
        let ok = st.store.verify_blob(&sha)?;
        Ok(Json(json!({ "sha256": sha, "intact": ok, "checked_at": now() })))
    })
    .await
}

async fn generate_draft(
    State(st): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<(StatusCode, Json<Revision>)> {
    let who = actor(&headers);
    blocking(move || {
        let exp = st.store.get_experiment(&id)?;
        let events = st.store.list_events(Some(&id), false)?;
        let context = build_workflow_context(&st, &exp)?;
        let content = st.interpreter.draft(&exp, &events, context.as_ref());
        let parent = st.store.list_revisions(&id)?.last().map(|r| r.id.clone());
        let rev = st.store.add_revision(&id, "ai", &content, parent.as_deref(), &format!("{who} (AI: {})", st.interpreter.name()))?;
        Ok((StatusCode::CREATED, Json(rev)))
    })
    .await
}

async fn list_revisions(State(st): State<Shared>, Path(id): Path<String>) -> AppResult<Json<Vec<Revision>>> {
    blocking(move || Ok(Json(st.store.list_revisions(&id)?))).await
}

#[derive(Deserialize)]
struct SaveRevisionBody {
    content: NotebookContent,
    parent_id: Option<String>,
}

/// 연구자가 수정한 실험일지를 새 리비전으로 저장한다(이전 리비전은 보존).
async fn save_revision(
    State(st): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<SaveRevisionBody>,
) -> AppResult<(StatusCode, Json<Revision>)> {
    let who = actor(&headers);
    blocking(move || {
        let events = st.store.list_events(Some(&id), true)?;
        validate_sources(&body.content, &events).map_err(AppError::BadRequest)?;
        let rev = st.store.add_revision(&id, "researcher", &body.content, body.parent_id.as_deref(), &who)?;
        Ok((StatusCode::CREATED, Json(rev)))
    })
    .await
}

#[derive(Deserialize)]
struct FinalizeBody {
    signer: String,
}

async fn finalize_revision(
    State(st): State<Shared>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<FinalizeBody>,
) -> AppResult<Json<Revision>> {
    let who = actor(&headers);
    blocking(move || Ok(Json(st.store.finalize_revision(&id, &body.signer, &who)?))).await
}

#[derive(Deserialize)]
struct ExportQuery {
    revision: Option<String>,
}

async fn export_markdown(
    State(st): State<Shared>,
    Path(id): Path<String>,
    Query(q): Query<ExportQuery>,
) -> AppResult<Response> {
    let (md, filename) = blocking(move || {
        let exp = st.store.get_experiment(&id)?;
        let revs = st.store.list_revisions(&id)?;
        let rev = match q.revision {
            Some(r) => revs.into_iter().find(|x| x.id == r).ok_or_else(|| AppError::NotFound(format!("리비전 {r}")))?,
            None => revs.into_iter().last().ok_or_else(|| AppError::NotFound("실험일지 초안이 아직 없습니다".into()))?,
        };
        let events = st.store.list_events(Some(&id), false)?;
        let (_, broken) = st.store.verify_audit_chain()?;
        // 일부 브라우저는 한글 파일명을 거부하므로 ASCII 이름을 쓴다(제목은 문서 안에 있음)
        let date: String = exp.started_at.chars().take(10).filter(|c| c.is_ascii_digit()).collect();
        let filename = format!("lablog_{date}_{}_v{}.md", &exp.id[..exp.id.len().min(8)], rev.version);
        Ok((crate::export::to_markdown(&exp, &rev, &events, st.tz, broken.is_none()), filename))
    })
    .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "text/markdown; charset=utf-8".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{filename}\"")),
        ],
        md,
    )
        .into_response())
}

#[derive(Deserialize)]
struct AuditQuery {
    entity_id: Option<String>,
}

async fn audit_log(State(st): State<Shared>, Query(q): Query<AuditQuery>) -> AppResult<Json<Vec<AuditEntry>>> {
    blocking(move || Ok(Json(st.store.audit_log(q.entity_id.as_deref())?))).await
}

async fn verify_audit(State(st): State<Shared>) -> AppResult<Json<Value>> {
    blocking(move || {
        let (count, broken) = st.store.verify_audit_chain()?;
        Ok(Json(json!({ "entries": count, "intact": broken.is_none(), "first_broken_seq": broken })))
    })
    .await
}

#[cfg(test)]
mod tests {
    #[test]
    fn percent_decode_korean() {
        assert_eq!(super::percent_decode("%ED%99%8D%EA%B8%B8%EB%8F%99"), "홍길동");
        assert_eq!(super::percent_decode("abc%2"), "abc%2");
        assert_eq!(super::percent_decode("plain"), "plain");
    }
}
