//! 이벤트 중심 데이터 모델.
//!
//! Project → Experiment → ExperimentEvent(원본 기록) → AI Interpretation → NotebookRevision

use serde::{Deserialize, Serialize};

/// 검사(test order). 환자·검체 하나에 감염병·검사방법을 지정하면
/// Dynamic Workflow Engine(`master_data`)이 SOP·승인시약·장비·필요 기록 양식을 자동으로 연결한다.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Experiment {
    pub id: String,
    pub title: String,
    pub purpose: Option<String>,
    pub specimen_id: Option<String>,
    pub disease_id: Option<String>,
    pub test_method_id: Option<String>,
    /// 검사 등록 시점에 적용된 workflow_template 버전 (SOP 개정과 무관하게 과거 기록에 그대로 보존됨)
    pub workflow_version: Option<i64>,
    pub reagent_lot_id: Option<String>,
    pub equipment_id: Option<String>,
    /// active | review | finalized
    pub status: String,
    pub started_at: String,
    pub created_at: String,
    pub created_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewExperiment {
    /// 클라이언트(오프라인)에서 생성한 UUID. 없으면 서버가 생성한다.
    pub id: Option<String>,
    pub title: String,
    pub purpose: Option<String>,
    pub specimen_id: Option<String>,
    pub disease_id: Option<String>,
    pub test_method_id: Option<String>,
    pub workflow_version: Option<i64>,
    pub reagent_lot_id: Option<String>,
    pub equipment_id: Option<String>,
    pub started_at: Option<String>,
}

/// 내부 환자 식별정보. (실제 기관 환자번호·방통시스템 번호는 Phase 4에서 추가)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Patient {
    pub id: String,
    pub internal_no: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewPatient {
    pub id: Option<String>,
    pub internal_no: String,
}

/// 검체. 한 환자에게 여러 검체가 있을 수 있다.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Specimen {
    pub id: String,
    pub patient_id: String,
    pub org_specimen_no: String,
    pub specimen_type: Option<String>,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewSpecimen {
    pub id: Option<String>,
    pub patient_id: String,
    pub org_specimen_no: String,
    pub specimen_type: Option<String>,
}

/// 시약 Lot. 제품(`master_data::ReagentProduct`) 기준정보에 실사용 Lot을 연결한다.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReagentLot {
    pub id: String,
    pub product_id: String,
    pub lot_no: String,
    pub expiry_date: String,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewReagentLot {
    pub id: Option<String>,
    pub product_id: String,
    pub lot_no: String,
    pub expiry_date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EventKind {
    Photo,
    Voice,
    Memo,
    Measurement,
    File,
}

impl EventKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EventKind::Photo => "photo",
            EventKind::Voice => "voice",
            EventKind::Memo => "memo",
            EventKind::Measurement => "measurement",
            EventKind::File => "file",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "photo" => EventKind::Photo,
            "voice" => EventKind::Voice,
            "memo" => EventKind::Memo,
            "measurement" => EventKind::Measurement,
            "file" => EventKind::File,
            _ => return None,
        })
    }
    pub fn label(&self) -> &'static str {
        match self {
            EventKind::Photo => "사진",
            EventKind::Voice => "음성 메모",
            EventKind::Memo => "메모",
            EventKind::Measurement => "측정값",
            EventKind::File => "파일",
        }
    }
}

/// 텍스트의 출처. 연구자가 직접 입력한 것과 기계가 만든 것을 구분한다.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TextOrigin {
    /// 연구자가 직접 입력
    Typed,
    /// 음성인식(STT) 결과 — 검토 필요
    Stt,
    /// 문자인식(OCR) 결과 — 검토 필요
    Ocr,
}

impl TextOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            TextOrigin::Typed => "typed",
            TextOrigin::Stt => "stt",
            TextOrigin::Ocr => "ocr",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "typed" => TextOrigin::Typed,
            "stt" => TextOrigin::Stt,
            "ocr" => TextOrigin::Ocr,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Measurement {
    pub value: Option<f64>,
    pub unit: Option<String>,
    pub sample: Option<String>,
    pub instrument: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    /// None이면 임시 보관함(귀속 미정)
    pub experiment_id: Option<String>,
    pub kind: EventKind,
    pub text: Option<String>,
    pub text_origin: TextOrigin,
    pub measurement: Option<Measurement>,
    /// 이 기록이 어떤 form_template 필드에 대응하는지 (예: "pcr_result.ct_value"). 없으면 자유 기록.
    pub form_field_key: Option<String>,
    /// 연구자 기기에서의 촬영·입력 시각
    pub captured_at: String,
    /// 서버 수신 시각
    pub received_at: String,
    pub author: String,
    pub file: Option<FileRef>,
    pub retracted_at: Option<String>,
    pub retract_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileRef {
    pub sha256: String,
    pub name: Option<String>,
    pub mime: Option<String>,
    pub size: i64,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Revision {
    pub id: String,
    pub experiment_id: String,
    pub version: i64,
    /// draft | final
    pub status: String,
    /// ai | researcher
    pub origin: String,
    pub content: NotebookContent,
    pub content_sha256: String,
    pub parent_id: Option<String>,
    pub created_at: String,
    pub created_by: String,
    pub signed_by: Option<String>,
    pub signed_at: Option<String>,
}

/// 실험일지 본문. 모든 문장은 근거 이벤트를 가진다.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct NotebookContent {
    pub title: String,
    pub sections: Vec<Section>,
    pub measurements: Vec<MeasurementRow>,
    pub questions: Vec<Question>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Section {
    pub key: String,
    pub heading: String,
    pub sentences: Vec<Sentence>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sentence {
    pub text: String,
    /// 근거가 되는 원본 이벤트 ID
    pub sources: Vec<String>,
    /// ai | researcher
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MeasurementRow {
    pub value: String,
    pub unit: String,
    pub sample: Option<String>,
    pub time: String,
    pub source: String,
    /// typed | stt | ocr | structured
    pub origin: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Question {
    pub id: String,
    pub text: String,
    pub sources: Vec<String>,
}

/// 검사(test order)에 연결된 감염병·검사방법·SOP·시약Lot·장비를 초안 생성기에 전달하기 위한
/// 사람이 읽을 수 있는 요약. 기준정보(`master_data`)와 트랜잭션 데이터(`Experiment`,
/// `ReagentLot`)를 조인한 결과이며, 초안 생성기는 이 값만 보고 코드를 바꾸지 않고도
/// 어떤 감염병·검사방법이든 동일한 로직으로 "적용 검사방법/SOP/시약" 문단을 만들 수 있다.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WorkflowContext {
    pub disease_name: Option<String>,
    pub test_method_name: Option<String>,
    pub sop_title: Option<String>,
    pub sop_revision: Option<String>,
    pub reagent_product_name: Option<String>,
    pub reagent_lot_no: Option<String>,
    pub reagent_lot_expiry: Option<String>,
    pub equipment_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuditEntry {
    pub seq: i64,
    pub at: String,
    pub actor: String,
    pub action: String,
    pub entity: String,
    pub entity_id: String,
    pub detail: serde_json::Value,
    pub prev_hash: String,
    pub hash: String,
}
