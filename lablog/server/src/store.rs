//! SQLite 저장소 + 내용 주소(content-addressed) 원본 파일 저장소 + 해시 체인 감사 로그.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::models::*;

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS patients (
    id           TEXT PRIMARY KEY,
    internal_no  TEXT NOT NULL,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS specimens (
    id              TEXT PRIMARY KEY,
    patient_id      TEXT NOT NULL REFERENCES patients(id),
    org_specimen_no TEXT NOT NULL,
    specimen_type   TEXT,
    status          TEXT NOT NULL DEFAULT 'received',
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS specimens_by_patient ON specimens(patient_id);

CREATE TABLE IF NOT EXISTS reagent_lots (
    id           TEXT PRIMARY KEY,
    product_id   TEXT NOT NULL,
    lot_no       TEXT NOT NULL,
    expiry_date  TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'available',
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reagent_lots_by_product ON reagent_lots(product_id);

-- 검사(test order). 감염병·검사방법을 선택하면 Dynamic Workflow Engine(기준정보, data/master/*.json)이
-- SOP·승인시약·장비·필요 기록 양식을 자동으로 연결한다. disease_id/test_method_id 등은 기준정보 JSON의
-- id를 그대로 참조하며(별도 테이블이 아니므로 FK 제약은 걸지 않는다), workflow_version은 검사 등록
-- 당시 적용된 버전을 그대로 보존해 SOP가 나중에 개정되어도 과거 기록이 바뀌지 않도록 한다.
CREATE TABLE IF NOT EXISTS experiments (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    purpose           TEXT,
    specimen_id       TEXT REFERENCES specimens(id),
    disease_id        TEXT,
    test_method_id    TEXT,
    workflow_version  INTEGER,
    reagent_lot_id    TEXT REFERENCES reagent_lots(id),
    equipment_id      TEXT,
    status            TEXT NOT NULL DEFAULT 'active',
    started_at        TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    created_by        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blobs (
    sha256     TEXT PRIMARY KEY,
    size       INTEGER NOT NULL,
    mime       TEXT,
    stored_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    id              TEXT PRIMARY KEY,
    experiment_id   TEXT REFERENCES experiments(id),
    kind            TEXT NOT NULL,
    text            TEXT,
    text_origin     TEXT NOT NULL DEFAULT 'typed',
    measurement     TEXT,
    form_field_key  TEXT,
    captured_at     TEXT NOT NULL,
    captured_utc    TEXT NOT NULL,
    received_at     TEXT NOT NULL,
    author          TEXT NOT NULL,
    file_sha256     TEXT REFERENCES blobs(sha256),
    file_name       TEXT,
    retracted_at    TEXT,
    retract_reason  TEXT
);
CREATE INDEX IF NOT EXISTS events_by_experiment ON events(experiment_id, captured_utc);

CREATE TABLE IF NOT EXISTS revisions (
    id              TEXT PRIMARY KEY,
    experiment_id   TEXT NOT NULL REFERENCES experiments(id),
    version         INTEGER NOT NULL,
    status          TEXT NOT NULL,
    origin          TEXT NOT NULL,
    content         TEXT NOT NULL,
    content_sha256  TEXT NOT NULL,
    parent_id       TEXT,
    created_at      TEXT NOT NULL,
    created_by      TEXT NOT NULL,
    signed_by       TEXT,
    signed_at       TEXT,
    UNIQUE (experiment_id, version)
);

CREATE TABLE IF NOT EXISTS audit_log (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    at         TEXT NOT NULL,
    actor      TEXT NOT NULL,
    action     TEXT NOT NULL,
    entity     TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    detail     TEXT NOT NULL,
    prev_hash  TEXT NOT NULL,
    hash       TEXT NOT NULL
);
"#;

const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub struct Store {
    conn: Mutex<Connection>,
    files_dir: PathBuf,
}

pub struct NewEvent {
    pub id: String,
    pub experiment_id: Option<String>,
    pub kind: EventKind,
    pub text: Option<String>,
    pub text_origin: TextOrigin,
    pub measurement: Option<Measurement>,
    pub form_field_key: Option<String>,
    pub captured_at: String,
    pub author: String,
    pub file: Option<NewFile>,
}

pub struct NewFile {
    pub bytes: Vec<u8>,
    pub name: Option<String>,
    pub mime: Option<String>,
    /// 클라이언트가 계산한 해시. 있으면 서버 계산값과 일치해야 한다.
    pub client_sha256: Option<String>,
}

impl Store {
    pub fn open(data_dir: &Path) -> AppResult<Self> {
        std::fs::create_dir_all(data_dir)?;
        let files_dir = data_dir.join("files");
        std::fs::create_dir_all(&files_dir)?;
        let conn = Connection::open(data_dir.join("lablog.sqlite3"))?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self { conn: Mutex::new(conn), files_dir })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    // ───────────────────────── 감사 로그 ─────────────────────────

    fn audit(
        conn: &Connection,
        actor: &str,
        action: &str,
        entity: &str,
        entity_id: &str,
        detail: Value,
    ) -> AppResult<()> {
        let prev_hash: String = conn
            .query_row("SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1", [], |r| r.get(0))
            .optional()?
            .unwrap_or_else(|| GENESIS_HASH.to_string());
        let at = now();
        let detail_s = detail.to_string();
        let hash = audit_hash(&prev_hash, &at, actor, action, entity, entity_id, &detail_s);
        conn.execute(
            "INSERT INTO audit_log (at, actor, action, entity, entity_id, detail, prev_hash, hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![at, actor, action, entity, entity_id, detail_s, prev_hash, hash],
        )?;
        Ok(())
    }

    pub fn audit_log(&self, entity_id: Option<&str>) -> AppResult<Vec<AuditEntry>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT seq, at, actor, action, entity, entity_id, detail, prev_hash, hash
             FROM audit_log WHERE (?1 IS NULL OR entity_id = ?1) ORDER BY seq",
        )?;
        let rows = stmt
            .query_map(params![entity_id], |r| {
                let detail: String = r.get(6)?;
                Ok(AuditEntry {
                    seq: r.get(0)?,
                    at: r.get(1)?,
                    actor: r.get(2)?,
                    action: r.get(3)?,
                    entity: r.get(4)?,
                    entity_id: r.get(5)?,
                    detail: serde_json::from_str(&detail).unwrap_or(Value::Null),
                    prev_hash: r.get(7)?,
                    hash: r.get(8)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// 감사 로그 해시 체인을 처음부터 다시 계산해 위변조 여부를 확인한다.
    /// 깨진 첫 번째 항목의 seq를 반환한다.
    pub fn verify_audit_chain(&self) -> AppResult<(usize, Option<i64>)> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT seq, at, actor, action, entity, entity_id, detail, prev_hash, hash
             FROM audit_log ORDER BY seq",
        )?;
        let mut rows = stmt.query([])?;
        let mut expected_prev = GENESIS_HASH.to_string();
        let mut count = 0;
        while let Some(r) = rows.next()? {
            count += 1;
            let seq: i64 = r.get(0)?;
            let (at, actor, action, entity, entity_id, detail, prev, hash): (
                String, String, String, String, String, String, String, String,
            ) = (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?);
            let recomputed = audit_hash(&prev, &at, &actor, &action, &entity, &entity_id, &detail);
            if prev != expected_prev || recomputed != hash {
                return Ok((count, Some(seq)));
            }
            expected_prev = hash;
        }
        Ok((count, None))
    }

    // ───────────────────────── 실험 ─────────────────────────

    pub fn create_experiment(&self, new: NewExperiment, actor: &str) -> AppResult<(Experiment, bool)> {
        let title = new.title.trim();
        if title.is_empty() {
            return Err(AppError::BadRequest("실험명이 비어 있습니다".into()));
        }
        let id = match new.id {
            Some(id) => validate_id(&id)?,
            None => uuid::Uuid::new_v4().to_string(),
        };
        // 오프라인 동기화 재전송에 대비해 멱등하게 처리
        if let Some(existing) = self.get_experiment(&id).ok() {
            return Ok((existing, false));
        }
        if let Some(specimen_id) = &new.specimen_id {
            self.get_specimen(specimen_id)?;
        }
        if let Some(lot_id) = &new.reagent_lot_id {
            self.get_reagent_lot(lot_id)?;
        }
        let created_at = now();
        let started_at = new.started_at.clone().unwrap_or_else(|| created_at.clone());
        let conn = self.conn();
        conn.execute(
            "INSERT INTO experiments (id, title, purpose, specimen_id, disease_id, test_method_id,
                                       workflow_version, reagent_lot_id, equipment_id, status, started_at,
                                       created_at, created_by)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'active', ?10, ?11, ?12)",
            params![
                id, title, new.purpose, new.specimen_id, new.disease_id, new.test_method_id,
                new.workflow_version, new.reagent_lot_id, new.equipment_id, started_at, created_at, actor,
            ],
        )?;
        Self::audit(
            &conn, actor, "experiment.create", "experiment", &id,
            json!({
                "title": title, "purpose": new.purpose, "specimen_id": new.specimen_id,
                "disease_id": new.disease_id, "test_method_id": new.test_method_id,
                "workflow_version": new.workflow_version, "reagent_lot_id": new.reagent_lot_id,
                "equipment_id": new.equipment_id,
            }),
        )?;
        drop(conn);
        Ok((self.get_experiment(&id)?, true))
    }

    // ───────────────────────── 환자 · 검체 · 시약 Lot ─────────────────────────

    pub fn create_patient(&self, new: NewPatient, actor: &str) -> AppResult<Patient> {
        let internal_no = new.internal_no.trim();
        if internal_no.is_empty() {
            return Err(AppError::BadRequest("환자번호가 비어 있습니다".into()));
        }
        let id = match new.id {
            Some(id) => validate_id(&id)?,
            None => uuid::Uuid::new_v4().to_string(),
        };
        let created_at = now();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO patients (id, internal_no, created_at) VALUES (?1, ?2, ?3)",
            params![id, internal_no, created_at],
        )?;
        Self::audit(&conn, actor, "patient.create", "patient", &id, json!({ "internal_no": internal_no }))?;
        drop(conn);
        self.get_patient(&id)
    }

    pub fn get_patient(&self, id: &str) -> AppResult<Patient> {
        self.conn()
            .query_row("SELECT * FROM patients WHERE id = ?1", [id], |r| {
                Ok(Patient { id: r.get("id")?, internal_no: r.get("internal_no")?, created_at: r.get("created_at")? })
            })
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("환자 {id}")))
    }

    pub fn list_patients(&self) -> AppResult<Vec<Patient>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT * FROM patients ORDER BY created_at DESC")?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Patient { id: r.get("id")?, internal_no: r.get("internal_no")?, created_at: r.get("created_at")? })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn create_specimen(&self, new: NewSpecimen, actor: &str) -> AppResult<Specimen> {
        let org_no = new.org_specimen_no.trim();
        if org_no.is_empty() {
            return Err(AppError::BadRequest("검체번호가 비어 있습니다".into()));
        }
        self.get_patient(&new.patient_id)?;
        let id = match new.id {
            Some(id) => validate_id(&id)?,
            None => uuid::Uuid::new_v4().to_string(),
        };
        let created_at = now();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO specimens (id, patient_id, org_specimen_no, specimen_type, status, created_at)
             VALUES (?1, ?2, ?3, ?4, 'received', ?5)",
            params![id, new.patient_id, org_no, new.specimen_type, created_at],
        )?;
        Self::audit(&conn, actor, "specimen.create", "specimen", &id,
            json!({ "patient_id": new.patient_id, "org_specimen_no": org_no }))?;
        drop(conn);
        self.get_specimen(&id)
    }

    pub fn get_specimen(&self, id: &str) -> AppResult<Specimen> {
        self.conn()
            .query_row("SELECT * FROM specimens WHERE id = ?1", [id], specimen_from_row)
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("검체 {id}")))
    }

    pub fn list_specimens(&self, patient_id: Option<&str>) -> AppResult<Vec<Specimen>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT * FROM specimens WHERE (?1 IS NULL OR patient_id = ?1) ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([patient_id], specimen_from_row)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn create_reagent_lot(&self, new: NewReagentLot, actor: &str) -> AppResult<ReagentLot> {
        let lot_no = new.lot_no.trim();
        if lot_no.is_empty() {
            return Err(AppError::BadRequest("Lot 번호가 비어 있습니다".into()));
        }
        chrono::NaiveDate::parse_from_str(&new.expiry_date, "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest(format!("잘못된 유효기간: {}", new.expiry_date)))?;
        let id = match new.id {
            Some(id) => validate_id(&id)?,
            None => uuid::Uuid::new_v4().to_string(),
        };
        let created_at = now();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO reagent_lots (id, product_id, lot_no, expiry_date, status, created_at)
             VALUES (?1, ?2, ?3, ?4, 'available', ?5)",
            params![id, new.product_id, lot_no, new.expiry_date, created_at],
        )?;
        Self::audit(&conn, actor, "reagent_lot.create", "reagent_lot", &id,
            json!({ "product_id": new.product_id, "lot_no": lot_no, "expiry_date": new.expiry_date }))?;
        drop(conn);
        self.get_reagent_lot(&id)
    }

    pub fn get_reagent_lot(&self, id: &str) -> AppResult<ReagentLot> {
        self.conn()
            .query_row("SELECT * FROM reagent_lots WHERE id = ?1", [id], reagent_lot_from_row)
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("시약 Lot {id}")))
    }

    pub fn list_reagent_lots(&self, product_id: Option<&str>) -> AppResult<Vec<ReagentLot>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT * FROM reagent_lots WHERE (?1 IS NULL OR product_id = ?1) ORDER BY expiry_date",
        )?;
        let rows = stmt.query_map([product_id], reagent_lot_from_row)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_experiment(&self, id: &str) -> AppResult<Experiment> {
        self.conn()
            .query_row("SELECT * FROM experiments WHERE id = ?1", [id], experiment_from_row)
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("실험 {id}")))
    }

    pub fn list_experiments(&self) -> AppResult<Vec<Experiment>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT * FROM experiments ORDER BY started_at DESC")?;
        let rows = stmt.query_map([], experiment_from_row)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn set_experiment_status(&self, id: &str, status: &str, actor: &str) -> AppResult<Experiment> {
        let current = self.get_experiment(id)?;
        if current.status == "finalized" {
            return Err(AppError::Conflict("확정된 실험은 상태를 변경할 수 없습니다".into()));
        }
        if !matches!(status, "active" | "review") {
            return Err(AppError::BadRequest(format!("알 수 없는 상태: {status}")));
        }
        let conn = self.conn();
        conn.execute("UPDATE experiments SET status = ?1 WHERE id = ?2", params![status, id])?;
        Self::audit(&conn, actor, "experiment.status", "experiment", id,
            json!({ "from": current.status, "to": status }))?;
        drop(conn);
        self.get_experiment(id)
    }

    // ───────────────────────── 이벤트(원본 기록) ─────────────────────────

    /// 원본 기록을 저장한다. 같은 ID로 재전송되면 기존 기록을 그대로 돌려준다(멱등).
    pub fn create_event(&self, new: NewEvent) -> AppResult<(Event, bool)> {
        let id = validate_id(&new.id)?;
        if let Ok(existing) = self.get_event(&id) {
            return Ok((existing, false));
        }
        if let Some(exp_id) = &new.experiment_id {
            let exp = self.get_experiment(exp_id)?;
            if exp.status == "finalized" {
                return Err(AppError::Conflict("확정된 실험에는 기록을 추가할 수 없습니다".into()));
            }
        }
        let has_text = new.text.as_deref().is_some_and(|t| !t.trim().is_empty());
        if new.file.is_none() && !has_text && new.measurement.is_none() {
            return Err(AppError::BadRequest("빈 기록입니다".into()));
        }

        let mut file_meta: Option<(String, Option<String>, Option<String>, usize)> = None;
        if let Some(f) = new.file {
            let digest = sha256_hex(&f.bytes);
            if let Some(client) = &f.client_sha256 {
                if !client.eq_ignore_ascii_case(&digest) {
                    return Err(AppError::BadRequest(format!(
                        "파일 해시 불일치 (클라이언트 {client}, 서버 {digest}) — 전송 중 손상 가능성"
                    )));
                }
            }
            self.write_blob(&digest, &f.bytes, f.mime.as_deref())?;
            file_meta = Some((digest, f.name, f.mime, f.bytes.len()));
        }

        let received_at = now();
        // 정렬용 UTC 시각 (원본 captured_at은 기기 시간대 그대로 보존)
        let captured_utc = chrono::DateTime::parse_from_rfc3339(&new.captured_at)
            .map(|t| t.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true))
            .map_err(|_| AppError::BadRequest(format!("잘못된 시각: {}", new.captured_at)))?;
        let measurement_json = new.measurement.as_ref().map(|m| serde_json::to_string(m).unwrap());
        let conn = self.conn();
        conn.execute(
            "INSERT INTO events (id, experiment_id, kind, text, text_origin, measurement, form_field_key,
                                 captured_at, captured_utc, received_at, author, file_sha256, file_name)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id, new.experiment_id, new.kind.as_str(), new.text, new.text_origin.as_str(),
                measurement_json, new.form_field_key, new.captured_at, captured_utc, received_at, new.author,
                file_meta.as_ref().map(|f| &f.0), file_meta.as_ref().and_then(|f| f.1.clone()),
            ],
        )?;
        Self::audit(
            &conn, &new.author, "event.create", "event", &id,
            json!({
                "experiment_id": new.experiment_id,
                "kind": new.kind.as_str(),
                "text_sha256": new.text.as_deref().map(|t| sha256_hex(t.as_bytes())),
                "file_sha256": file_meta.as_ref().map(|f| &f.0),
                "captured_at": new.captured_at,
            }),
        )?;
        drop(conn);
        Ok((self.get_event(&id)?, true))
    }

    pub fn get_event(&self, id: &str) -> AppResult<Event> {
        self.conn()
            .query_row(EVENT_SELECT_BY_ID, [id], event_from_row)
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("기록 {id}")))
    }

    /// experiment_id = None 이면 임시 보관함을 조회한다.
    pub fn list_events(&self, experiment_id: Option<&str>, include_retracted: bool) -> AppResult<Vec<Event>> {
        let conn = self.conn();
        let sql = format!(
            "{EVENT_SELECT} WHERE {} AND (?2 OR e.retracted_at IS NULL) ORDER BY e.captured_utc, e.received_at",
            if experiment_id.is_some() { "e.experiment_id = ?1" } else { "e.experiment_id IS NULL AND ?1 IS NULL" }
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![experiment_id, include_retracted], event_from_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_all_events(&self) -> AppResult<Vec<Event>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!("{EVENT_SELECT} ORDER BY e.captured_utc, e.received_at"))?;
        let rows = stmt.query_map([], event_from_row)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// 기록의 실험 귀속을 변경한다(임시 보관함 → 실험 등). 원본 내용은 변경하지 않는다.
    pub fn assign_event(&self, id: &str, experiment_id: Option<&str>, actor: &str) -> AppResult<Event> {
        let ev = self.get_event(id)?;
        for exp_id in [ev.experiment_id.as_deref(), experiment_id].into_iter().flatten() {
            if self.get_experiment(exp_id)?.status == "finalized" {
                return Err(AppError::Conflict("확정된 실험의 기록은 이동할 수 없습니다".into()));
            }
        }
        let conn = self.conn();
        conn.execute("UPDATE events SET experiment_id = ?1 WHERE id = ?2", params![experiment_id, id])?;
        Self::audit(&conn, actor, "event.assign", "event", id,
            json!({ "from": ev.experiment_id, "to": experiment_id }))?;
        drop(conn);
        self.get_event(id)
    }

    /// 기록은 삭제하지 않고 철회(retract) 표시만 한다. 사유는 필수.
    pub fn retract_event(&self, id: &str, reason: &str, actor: &str) -> AppResult<Event> {
        if reason.trim().is_empty() {
            return Err(AppError::BadRequest("철회 사유를 입력해야 합니다".into()));
        }
        let ev = self.get_event(id)?;
        if ev.retracted_at.is_some() {
            return Ok(ev);
        }
        if let Some(exp_id) = &ev.experiment_id {
            if self.get_experiment(exp_id)?.status == "finalized" {
                return Err(AppError::Conflict("확정된 실험의 기록은 철회할 수 없습니다".into()));
            }
        }
        let conn = self.conn();
        conn.execute(
            "UPDATE events SET retracted_at = ?1, retract_reason = ?2 WHERE id = ?3",
            params![now(), reason, id],
        )?;
        Self::audit(&conn, actor, "event.retract", "event", id, json!({ "reason": reason }))?;
        drop(conn);
        self.get_event(id)
    }

    // ───────────────────────── 원본 파일 ─────────────────────────

    fn blob_path(&self, sha: &str) -> PathBuf {
        self.files_dir.join(&sha[..2]).join(sha)
    }

    fn write_blob(&self, sha: &str, bytes: &[u8], mime: Option<&str>) -> AppResult<()> {
        let path = self.blob_path(sha);
        if !path.exists() {
            std::fs::create_dir_all(path.parent().unwrap())?;
            let tmp = path.with_extension("part");
            std::fs::write(&tmp, bytes)?;
            std::fs::rename(&tmp, &path)?;
        }
        self.conn().execute(
            "INSERT OR IGNORE INTO blobs (sha256, size, mime, stored_at) VALUES (?1, ?2, ?3, ?4)",
            params![sha, bytes.len() as i64, mime, now()],
        )?;
        Ok(())
    }

    pub fn read_blob(&self, sha: &str) -> AppResult<(Vec<u8>, Option<String>)> {
        if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(AppError::BadRequest("잘못된 해시".into()));
        }
        let mime: Option<String> = self
            .conn()
            .query_row("SELECT mime FROM blobs WHERE sha256 = ?1", [sha], |r| r.get(0))
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("파일 {sha}")))?;
        Ok((std::fs::read(self.blob_path(sha))?, mime))
    }

    /// 저장된 원본 파일을 다시 읽어 해시가 일치하는지 확인한다.
    pub fn verify_blob(&self, sha: &str) -> AppResult<bool> {
        let (bytes, _) = self.read_blob(sha)?;
        Ok(sha256_hex(&bytes) == sha)
    }

    // ───────────────────────── 실험일지 리비전 ─────────────────────────

    pub fn add_revision(
        &self,
        experiment_id: &str,
        origin: &str,
        content: &NotebookContent,
        parent_id: Option<&str>,
        actor: &str,
    ) -> AppResult<Revision> {
        let exp = self.get_experiment(experiment_id)?;
        if exp.status == "finalized" {
            return Err(AppError::Conflict("이미 확정된 실험일지입니다".into()));
        }
        let content_s = serde_json::to_string(content).map_err(|e| AppError::Internal(e.to_string()))?;
        let content_sha = sha256_hex(content_s.as_bytes());
        let id = uuid::Uuid::new_v4().to_string();
        let conn = self.conn();
        let version: i64 = conn.query_row(
            "SELECT COALESCE(MAX(version), 0) + 1 FROM revisions WHERE experiment_id = ?1",
            [experiment_id],
            |r| r.get(0),
        )?;
        conn.execute(
            "INSERT INTO revisions (id, experiment_id, version, status, origin, content, content_sha256,
                                    parent_id, created_at, created_by)
             VALUES (?1, ?2, ?3, 'draft', ?4, ?5, ?6, ?7, ?8, ?9)",
            params![id, experiment_id, version, origin, content_s, content_sha, parent_id, now(), actor],
        )?;
        Self::audit(&conn, actor, "revision.create", "experiment", experiment_id,
            json!({ "revision_id": id, "version": version, "origin": origin, "content_sha256": content_sha }))?;
        if exp.status == "active" {
            conn.execute("UPDATE experiments SET status = 'review' WHERE id = ?1", [experiment_id])?;
        }
        drop(conn);
        self.get_revision(&id)
    }

    pub fn get_revision(&self, id: &str) -> AppResult<Revision> {
        self.conn()
            .query_row("SELECT * FROM revisions WHERE id = ?1", [id], revision_from_row)
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("리비전 {id}")))
    }

    pub fn list_revisions(&self, experiment_id: &str) -> AppResult<Vec<Revision>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT * FROM revisions WHERE experiment_id = ?1 ORDER BY version")?;
        let rows = stmt.query_map([experiment_id], revision_from_row)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// 연구자가 리비전을 검토·확정(전자서명)한다. 확정 후에는 실험 전체가 잠긴다.
    pub fn finalize_revision(&self, revision_id: &str, signer: &str, actor: &str) -> AppResult<Revision> {
        if signer.trim().is_empty() {
            return Err(AppError::BadRequest("서명자 이름이 필요합니다".into()));
        }
        let rev = self.get_revision(revision_id)?;
        let exp = self.get_experiment(&rev.experiment_id)?;
        if exp.status == "finalized" {
            return Err(AppError::Conflict("이미 확정된 실험일지입니다".into()));
        }
        let latest = self.list_revisions(&rev.experiment_id)?.last().map(|r| r.id.clone());
        if latest.as_deref() != Some(revision_id) {
            return Err(AppError::Conflict("최신 리비전만 확정할 수 있습니다".into()));
        }
        let signed_at = now();
        let conn = self.conn();
        conn.execute(
            "UPDATE revisions SET status = 'final', signed_by = ?1, signed_at = ?2 WHERE id = ?3",
            params![signer, signed_at, revision_id],
        )?;
        conn.execute("UPDATE experiments SET status = 'finalized' WHERE id = ?1", [&rev.experiment_id])?;
        Self::audit(&conn, actor, "revision.finalize", "experiment", &rev.experiment_id,
            json!({ "revision_id": revision_id, "version": rev.version, "signed_by": signer,
                    "content_sha256": rev.content_sha256 }))?;
        drop(conn);
        self.get_revision(revision_id)
    }
}

fn audit_hash(prev: &str, at: &str, actor: &str, action: &str, entity: &str, entity_id: &str, detail: &str) -> String {
    let mut h = Sha256::new();
    for part in [prev, at, actor, action, entity, entity_id, detail] {
        h.update(part.as_bytes());
        h.update([0x1f]);
    }
    hex::encode(h.finalize())
}

fn validate_id(id: &str) -> AppResult<String> {
    let id = id.trim();
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(AppError::BadRequest(format!("잘못된 ID: {id}")));
    }
    Ok(id.to_string())
}

fn experiment_from_row(r: &Row) -> rusqlite::Result<Experiment> {
    Ok(Experiment {
        id: r.get("id")?,
        title: r.get("title")?,
        purpose: r.get("purpose")?,
        specimen_id: r.get("specimen_id")?,
        disease_id: r.get("disease_id")?,
        test_method_id: r.get("test_method_id")?,
        workflow_version: r.get("workflow_version")?,
        reagent_lot_id: r.get("reagent_lot_id")?,
        equipment_id: r.get("equipment_id")?,
        status: r.get("status")?,
        started_at: r.get("started_at")?,
        created_at: r.get("created_at")?,
        created_by: r.get("created_by")?,
    })
}

fn specimen_from_row(r: &Row) -> rusqlite::Result<Specimen> {
    Ok(Specimen {
        id: r.get("id")?,
        patient_id: r.get("patient_id")?,
        org_specimen_no: r.get("org_specimen_no")?,
        specimen_type: r.get("specimen_type")?,
        status: r.get("status")?,
        created_at: r.get("created_at")?,
    })
}

fn reagent_lot_from_row(r: &Row) -> rusqlite::Result<ReagentLot> {
    Ok(ReagentLot {
        id: r.get("id")?,
        product_id: r.get("product_id")?,
        lot_no: r.get("lot_no")?,
        expiry_date: r.get("expiry_date")?,
        status: r.get("status")?,
        created_at: r.get("created_at")?,
    })
}

const EVENT_SELECT: &str = "SELECT e.*, b.size AS file_size, b.mime AS file_mime
    FROM events e LEFT JOIN blobs b ON b.sha256 = e.file_sha256";
const EVENT_SELECT_BY_ID: &str = "SELECT e.*, b.size AS file_size, b.mime AS file_mime
    FROM events e LEFT JOIN blobs b ON b.sha256 = e.file_sha256 WHERE e.id = ?1";

fn event_from_row(r: &Row) -> rusqlite::Result<Event> {
    let kind: String = r.get("kind")?;
    let origin: String = r.get("text_origin")?;
    let measurement: Option<String> = r.get("measurement")?;
    let sha: Option<String> = r.get("file_sha256")?;
    let file = match sha {
        Some(sha) => Some(FileRef {
            url: format!("/api/files/{sha}"),
            name: r.get("file_name")?,
            mime: r.get("file_mime")?,
            size: r.get::<_, Option<i64>>("file_size")?.unwrap_or(0),
            sha256: sha,
        }),
        None => None,
    };
    Ok(Event {
        id: r.get("id")?,
        experiment_id: r.get("experiment_id")?,
        kind: EventKind::parse(&kind).unwrap_or(EventKind::File),
        text: r.get("text")?,
        text_origin: TextOrigin::parse(&origin).unwrap_or(TextOrigin::Typed),
        measurement: measurement.and_then(|m| serde_json::from_str(&m).ok()),
        form_field_key: r.get("form_field_key")?,
        captured_at: r.get("captured_at")?,
        received_at: r.get("received_at")?,
        author: r.get("author")?,
        file,
        retracted_at: r.get("retracted_at")?,
        retract_reason: r.get("retract_reason")?,
    })
}

fn revision_from_row(r: &Row) -> rusqlite::Result<Revision> {
    let content: String = r.get("content")?;
    Ok(Revision {
        id: r.get("id")?,
        experiment_id: r.get("experiment_id")?,
        version: r.get("version")?,
        status: r.get("status")?,
        origin: r.get("origin")?,
        content: serde_json::from_str(&content).unwrap_or_default(),
        content_sha256: r.get("content_sha256")?,
        parent_id: r.get("parent_id")?,
        created_at: r.get("created_at")?,
        created_by: r.get("created_by")?,
        signed_by: r.get("signed_by")?,
        signed_at: r.get("signed_at")?,
    })
}
