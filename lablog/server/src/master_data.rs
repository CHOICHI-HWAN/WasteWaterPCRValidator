//! Dynamic Workflow/Form Engine의 기준정보 로더.
//!
//! 감염병·검사방법·SOP·시약제품·장비·업무규칙(workflow_template)·기록양식(form_template)은
//! 코드가 아니라 `data/master/*.json` 파일로 관리한다. 새 감염병이나 검사방법을 추가할 때
//! 소스코드를 수정하지 않고 이 JSON만 바꾸면 되도록 하는 것이 목적이다.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Disease {
    pub id: String,
    pub name: String,
    pub name_en: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub pathogen: Option<String>,
    #[serde(default)]
    pub report_scope: Vec<String>,
    #[serde(default)]
    pub regulatory_notice_id: Option<String>,
    #[serde(default)]
    pub regulatory_refs: Vec<String>,
}

/// 고시(규정) 자체의 개정 이력. 1년에 여러 번 개정되는 고시를 추적하기 위한 구조.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegulatoryRevision {
    pub doc_no: String,
    pub amendment_type: String,
    pub effective_date: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegulatoryNotice {
    pub id: String,
    pub title: String,
    pub issuer: String,
    #[serde(default)]
    pub source_url: Option<String>,
    pub current_revision: RegulatoryRevision,
    #[serde(default)]
    pub history: Vec<RegulatoryRevision>,
}

/// 질병별 "진단을 위한 검사기준" — 어떤 검체에 어떤 검사기준이 적용되는지.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticCriterion {
    #[serde(default)]
    pub specimen_types: Vec<String>,
    pub method: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticCriteriaGroup {
    pub diagnosis_type: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub criteria: Vec<DiagnosticCriterion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticCriteria {
    pub id: String,
    pub disease_id: String,
    #[serde(default)]
    pub groups: Vec<DiagnosticCriteriaGroup>,
    #[serde(default)]
    pub lab_criteria_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestMethod {
    pub id: String,
    pub disease_id: String,
    pub name: String,
    pub method_type: String,
    pub product_name: String,
    pub manufacturer: String,
    pub catalog_no: String,
    pub approved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SopDocument {
    pub id: String,
    pub doc_no: String,
    pub title: String,
    pub revision_no: String,
    pub effective_date: String,
    #[serde(default)]
    pub applicable_test_method_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowTemplate {
    pub id: String,
    pub test_method_id: String,
    pub version: i64,
    pub sop_document_id: String,
    #[serde(default)]
    pub required_form_keys: Vec<String>,
    #[serde(default)]
    pub related_form_keys: Vec<String>,
    #[serde(default)]
    pub approved_reagent_product_ids: Vec<String>,
    #[serde(default)]
    pub equipment_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormField {
    pub name: String,
    pub label: String,
    #[serde(rename = "type")]
    pub field_type: String,
    #[serde(default)]
    pub required: bool,
    pub unit: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormTemplate {
    pub key: String,
    pub version: i64,
    pub title: String,
    pub fields: Vec<FormField>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReagentProduct {
    pub id: String,
    pub name: String,
    pub manufacturer: String,
    pub catalog_no: String,
    pub approved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Equipment {
    pub id: String,
    pub name: String,
    pub serial_no: String,
}

/// 검사방법 하나를 선택했을 때 화면에 바로 표시할 전체 연결 정보.
#[derive(Debug, Clone, Serialize)]
pub struct WorkflowBundle<'a> {
    pub test_method: &'a TestMethod,
    pub workflow: &'a WorkflowTemplate,
    pub sop: &'a SopDocument,
    pub required_forms: Vec<&'a FormTemplate>,
    pub related_forms: Vec<&'a FormTemplate>,
    pub approved_reagents: Vec<&'a ReagentProduct>,
    pub equipment: Vec<&'a Equipment>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct MasterData {
    pub diseases: Vec<Disease>,
    pub test_methods: Vec<TestMethod>,
    pub sop_documents: Vec<SopDocument>,
    pub workflow_templates: Vec<WorkflowTemplate>,
    pub form_templates: Vec<FormTemplate>,
    pub reagent_products: Vec<ReagentProduct>,
    pub equipment: Vec<Equipment>,
    pub regulatory_notices: Vec<RegulatoryNotice>,
    pub diagnostic_criteria: Vec<DiagnosticCriteria>,
}

impl MasterData {
    /// `dir` (`data/master`)에서 JSON 파일들을 읽어 메모리에 올린다.
    /// 파일이 없으면 빈 목록으로 둔다(기준정보 미등록 상태 — 엔진이 동작은 하되 선택지가 없음).
    pub fn load(dir: &Path) -> AppResult<Self> {
        Ok(Self {
            diseases: load_json(dir, "diseases.json")?,
            test_methods: load_json(dir, "test_methods.json")?,
            sop_documents: load_json(dir, "sop_documents.json")?,
            workflow_templates: load_json(dir, "workflow_templates.json")?,
            form_templates: load_json(dir, "form_templates.json")?,
            reagent_products: load_json(dir, "reagent_products.json")?,
            equipment: load_json(dir, "equipment.json")?,
            regulatory_notices: load_json(dir, "regulatory_notices.json")?,
            diagnostic_criteria: load_json(dir, "diagnostic_criteria.json")?,
        })
    }

    pub fn test_methods_for_disease(&self, disease_id: &str) -> Vec<&TestMethod> {
        self.test_methods.iter().filter(|t| t.disease_id == disease_id && t.approved).collect()
    }

    pub fn form_template(&self, key: &str) -> Option<&FormTemplate> {
        self.form_templates.iter().find(|f| f.key == key)
    }

    /// 질병 ID로 고시상 "진단을 위한 검사기준"을 찾는다 (검체·검사기준 매핑 조회).
    pub fn diagnostic_criteria_for_disease(&self, disease_id: &str) -> Option<&DiagnosticCriteria> {
        self.diagnostic_criteria.iter().find(|d| d.disease_id == disease_id)
    }

    pub fn regulatory_notice(&self, id: &str) -> Option<&RegulatoryNotice> {
        self.regulatory_notices.iter().find(|n| n.id == id)
    }

    /// 검사방법 ID로 workflow_template을 찾아 SOP·양식·시약·장비를 한 번에 연결한다
    /// (Dynamic Workflow Engine의 핵심 조회).
    pub fn workflow_bundle(&self, test_method_id: &str) -> AppResult<WorkflowBundle<'_>> {
        let test_method = self
            .test_methods
            .iter()
            .find(|t| t.id == test_method_id)
            .ok_or_else(|| AppError::NotFound(format!("검사방법 {test_method_id}")))?;
        if !test_method.approved {
            return Err(AppError::BadRequest(format!("기관 승인되지 않은 검사방법입니다: {test_method_id}")));
        }
        let workflow = self
            .workflow_templates
            .iter()
            .find(|w| w.test_method_id == test_method_id)
            .ok_or_else(|| AppError::NotFound(format!("검사방법 {test_method_id}에 연결된 업무 규칙이 없습니다")))?;
        let sop = self
            .sop_documents
            .iter()
            .find(|s| s.id == workflow.sop_document_id)
            .ok_or_else(|| AppError::NotFound(format!("SOP {}", workflow.sop_document_id)))?;
        let required_forms = workflow.required_form_keys.iter().filter_map(|k| self.form_template(k)).collect();
        let related_forms = workflow.related_form_keys.iter().filter_map(|k| self.form_template(k)).collect();
        let approved_reagents = workflow
            .approved_reagent_product_ids
            .iter()
            .filter_map(|id| self.reagent_products.iter().find(|p| &p.id == id))
            .collect();
        let equipment = workflow
            .equipment_ids
            .iter()
            .filter_map(|id| self.equipment.iter().find(|e| &e.id == id))
            .collect();
        Ok(WorkflowBundle { test_method, workflow, sop, required_forms, related_forms, approved_reagents, equipment })
    }
}

fn load_json<T: for<'de> Deserialize<'de> + Default>(dir: &Path, file: &str) -> AppResult<T> {
    let path: PathBuf = dir.join(file);
    if !path.exists() {
        return Ok(T::default());
    }
    let text = std::fs::read_to_string(&path)?;
    serde_json::from_str(&text).map_err(|e| AppError::Internal(format!("{file} 파싱 실패: {e}")))
}
