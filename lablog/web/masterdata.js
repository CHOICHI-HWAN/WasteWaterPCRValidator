// Dynamic Workflow/Form Engine 기준정보 로더 (device-only 모드).
// data/master/*.json과 동일한 파일을 web/master/ 에 정적 자산으로 복사해 두고 fetch한다.
// 서버(Rust)의 master_data.rs와 같은 파일을 읽으므로, 감염병·검사방법을 추가할 때
// 이 JS/Rust 코드를 바꾸지 않고 JSON만 바꾸면 된다.

const FILES = {
  diseases: 'diseases.json',
  testMethods: 'test_methods.json',
  sopDocuments: 'sop_documents.json',
  workflowTemplates: 'workflow_templates.json',
  formTemplates: 'form_templates.json',
  reagentProducts: 'reagent_products.json',
  equipment: 'equipment.json',
  regulatoryNotices: 'regulatory_notices.json',
  diagnosticCriteria: 'diagnostic_criteria.json',
};

let cache = null;

export async function loadMasterData() {
  if (cache) return cache;
  const entries = await Promise.all(
    Object.entries(FILES).map(async ([key, file]) => {
      const res = await fetch(`master/${file}`);
      return [key, res.ok ? await res.json() : []];
    }),
  );
  cache = Object.fromEntries(entries);
  return cache;
}

export function testMethodsForDisease(master, diseaseId) {
  return master.testMethods.filter((t) => t.disease_id === diseaseId && t.approved);
}

export function formTemplate(master, key) {
  return master.formTemplates.find((f) => f.key === key) || null;
}

/// 검사방법을 선택하면 SOP·필요 양식·승인시약·장비를 한 번에 연결한다 (Dynamic Workflow Engine).
export function workflowBundle(master, testMethodId) {
  const testMethod = master.testMethods.find((t) => t.id === testMethodId);
  if (!testMethod || !testMethod.approved) return null;
  const workflow = master.workflowTemplates.find((w) => w.test_method_id === testMethodId);
  if (!workflow) return null;
  const sop = master.sopDocuments.find((s) => s.id === workflow.sop_document_id) || null;
  const requiredForms = workflow.required_form_keys.map((k) => formTemplate(master, k)).filter(Boolean);
  const relatedForms = workflow.related_form_keys.map((k) => formTemplate(master, k)).filter(Boolean);
  const approvedReagents = workflow.approved_reagent_product_ids
    .map((id) => master.reagentProducts.find((p) => p.id === id))
    .filter(Boolean);
  const equipment = workflow.equipment_ids.map((id) => master.equipment.find((e) => e.id === id)).filter(Boolean);
  return { testMethod, workflow, sop, requiredForms, relatedForms, approvedReagents, equipment };
}

/// 질병 ID로 고시상 "진단을 위한 검사기준"(검체·검사방법 매핑)을 찾는다.
export function diagnosticCriteriaForDisease(master, diseaseId) {
  return master.diagnosticCriteria.find((d) => d.disease_id === diseaseId) || null;
}

export function regulatoryNotice(master, id) {
  return master.regulatoryNotices.find((n) => n.id === id) || null;
}
