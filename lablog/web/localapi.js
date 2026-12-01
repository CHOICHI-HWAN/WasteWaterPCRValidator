// 기기 전용 모드의 "서버" — 실험일지 초안·리비전·확정·출력·백업을 이 기기 안에서 처리한다.
// 서버 API(server/src/api.rs)와 같은 규칙을 따른다: 근거 검증, 최신 리비전만 확정, 확정 후 잠금, 감사 기록.
import * as db from './localdb.js';
import { draft, validateSources, INTERPRETER_NAME } from './draft.js';
import { loadMasterData, workflowBundle } from './masterdata.js';

const { tx, reqP } = db;

const byTime = (a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at) || String(a.received_at ?? '').localeCompare(String(b.received_at ?? ''));

async function experimentEvents(id, includeRetracted) {
  const all = await tx(['events'], 'readonly', (t) => reqP(t.objectStore('events').index('experiment_id').getAll(id)));
  return all.filter((e) => includeRetracted || !e.retracted_at).sort(byTime);
}

async function revisionsOf(id) {
  const all = await tx(['revisions'], 'readonly', (t) => reqP(t.objectStore('revisions').index('experiment_id').getAll(id)));
  return all.sort((a, b) => a.version - b.version);
}

async function requireExperiment(id) {
  const exp = await db.getExperiment(id);
  if (!exp) throw new Error('실험을 찾을 수 없습니다');
  return exp;
}

export async function experimentDetail(id) {
  return { experiment: await requireExperiment(id), events: await experimentEvents(id, true), revisions: await revisionsOf(id) };
}

async function addRevision(expId, origin, content, parentId, actor) {
  const exp = await requireExperiment(expId);
  if (exp.status === 'finalized') throw new Error('이미 확정된 실험일지입니다');
  const revs = await revisionsOf(expId);
  const rev = {
    id: db.newId(), experiment_id: expId, version: (revs.at(-1)?.version || 0) + 1, status: 'draft', origin,
    content, content_sha256: await db.sha256Hex(JSON.stringify(content)), parent_id: parentId || null,
    created_at: new Date().toISOString(), created_by: actor, signed_by: null, signed_at: null,
  };
  await tx(['revisions', 'experiments'], 'readwrite', (t) => {
    t.objectStore('revisions').add(rev);
    if (exp.status === 'active') t.objectStore('experiments').put({ ...exp, status: 'review' });
  });
  await db.appendAudit(actor, 'revision.create', 'experiment', expId, { revision_id: rev.id, version: rev.version, origin, content_sha256: rev.content_sha256 });
  return rev;
}

/** 검사(experiment)에 연결된 기준정보를 사람이 읽을 수 있는 WorkflowContext로 조인한다(server api.rs와 동일). */
export async function buildWorkflowContext(exp) {
  if (!exp.test_method_id) return null;
  const master = await loadMasterData();
  const bundle = workflowBundle(master, exp.test_method_id);
  if (!bundle) return null;
  const disease = master.diseases.find((d) => d.id === bundle.testMethod.disease_id);
  let reagentProductName = null, reagentLotNo = null, reagentLotExpiry = null;
  if (exp.reagent_lot_id) {
    const lot = (await db.listReagentLots()).find((l) => l.id === exp.reagent_lot_id);
    if (lot) {
      reagentProductName = bundle.approvedReagents.find((p) => p.id === lot.product_id)?.name || null;
      reagentLotNo = lot.lot_no;
      reagentLotExpiry = lot.expiry_date;
    }
  }
  const equipment = exp.equipment_id ? bundle.equipment.find((e) => e.id === exp.equipment_id) : null;
  return {
    disease_name: disease?.name || null,
    test_method_name: bundle.testMethod.name,
    sop_title: bundle.sop?.title || null,
    sop_revision: bundle.sop?.revision_no || null,
    reagent_product_name: reagentProductName,
    reagent_lot_no: reagentLotNo,
    reagent_lot_expiry: reagentLotExpiry,
    equipment_name: equipment?.name || null,
  };
}

export async function generateDraft(expId, user) {
  const exp = await requireExperiment(expId);
  const context = await buildWorkflowContext(exp);
  const content = draft(exp, await experimentEvents(expId, false), context);
  const parent = (await revisionsOf(expId)).at(-1)?.id;
  return addRevision(expId, 'ai', content, parent, `${user} (AI: ${INTERPRETER_NAME})`);
}

export async function saveRevision(expId, content, parentId, user) {
  validateSources(content, await experimentEvents(expId, true));
  return addRevision(expId, 'researcher', content, parentId, user);
}

export async function finalizeRevision(revId, signer, user) {
  if (!signer?.trim()) throw new Error('서명자 이름이 필요합니다');
  const rev = await tx(['revisions'], 'readonly', (t) => reqP(t.objectStore('revisions').get(revId)));
  if (!rev) throw new Error('리비전을 찾을 수 없습니다');
  const exp = await requireExperiment(rev.experiment_id);
  if (exp.status === 'finalized') throw new Error('이미 확정된 실험일지입니다');
  if ((await revisionsOf(exp.id)).at(-1)?.id !== revId) throw new Error('최신 리비전만 확정할 수 있습니다');
  const signed = { ...rev, status: 'final', signed_by: signer.trim(), signed_at: new Date().toISOString() };
  await tx(['revisions', 'experiments'], 'readwrite', (t) => {
    t.objectStore('revisions').put(signed);
    t.objectStore('experiments').put({ ...exp, status: 'finalized' });
  });
  await db.appendAudit(user, 'revision.finalize', 'experiment', exp.id, { revision_id: revId, version: rev.version, signed_by: signed.signed_by, content_sha256: rev.content_sha256 });
  return signed;
}

/** 저장된 원본을 다시 해시해 기록 당시 값과 비교한다. */
export async function verifyFile(evId) {
  const ev = await tx(['events'], 'readonly', (t) => reqP(t.objectStore('events').get(evId)));
  if (!ev?.blob || !ev.sha256) return null;
  return (await db.sha256Hex(ev.blob)) === ev.sha256;
}

// ───────────── Markdown 출력 (server/src/export.rs 와 같은 형식) ─────────────

const pad = (n) => String(n).padStart(2, '0');
const local = (ts) => {
  const d = new Date(ts);
  if (!ts || Number.isNaN(d.getTime())) return ts || '—';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const KIND = { photo: '사진', voice: '음성 메모', memo: '메모', measurement: '측정값', file: '파일' };

export async function exportMarkdown(expId, revId) {
  const exp = await requireExperiment(expId);
  const revs = await revisionsOf(expId);
  const rev = revId ? revs.find((r) => r.id === revId) : revs.at(-1);
  if (!rev) throw new Error('실험일지 초안이 아직 없습니다');
  const events = await experimentEvents(expId, false);
  const audit = await db.verifyAuditChain();
  const index = new Map(events.map((e, i) => [e.id, i + 1]));
  const refs = (sources) => {
    const nums = [...new Set(sources.map((s) => index.get(s)).filter(Boolean))].sort((a, b) => a - b);
    if (!nums.length) return '';
    if (nums.length > 6) return ` [E${nums[0]}–E${nums.at(-1)}]`;
    return ` [${nums.map((n) => `E${n}`).join(', ')}]`;
  };
  const c = rev.content;
  const L = [];
  L.push(`# 실험일지 — ${c.title}\n`);
  L.push('| 항목 | 내용 |\n|---|---|');
  L.push(`| 검사 ID | \`${exp.id}\` |`);
  L.push(`| 시작 | ${local(exp.started_at)} |`);
  L.push(`| 문서 상태 | ${rev.status === 'final' ? '확정' : '초안(검토 전)'} · 리비전 v${rev.version} |`);
  if (rev.signed_by) L.push(`| 확정(서명) | ${rev.signed_by} · ${local(rev.signed_at)} |`);
  L.push('| 저장 위치 | 기기 전용 모드(이 기기의 브라우저) |');
  L.push('\n> ◇ = AI가 원본 기록을 정리한 문장 · ◆ = 연구자가 직접 작성/수정한 문장 · [E번호] = 근거 원본 기록\n');
  for (const s of c.sections) {
    L.push(`## ${s.heading}\n`);
    for (const st of s.sentences) L.push(`- ${st.origin === 'ai' ? '◇' : '◆'} ${st.text}${refs(st.sources)}`);
    L.push('');
  }
  if (c.measurements.length) {
    L.push('## 측정값 표\n\n| 시각 | 검체 | 값 | 단위 | 출처 | 근거 |\n|---|---|---|---|---|---|');
    const origin = { structured: '직접 입력', typed: '메모', stt: '음성 인식', ocr: 'OCR' };
    for (const m of c.measurements) L.push(`| ${m.time} | ${m.sample || '확인 필요'} | ${m.value} | ${m.unit} | ${origin[m.origin] || m.origin} |${refs([m.source])} |`);
    L.push('');
  }
  if (c.questions.length) {
    L.push(`## ${rev.status === 'final' ? '확정 시점 미해결 확인 사항' : '연구자 확인 필요'}\n`);
    for (const q of c.questions) L.push(`- [ ] ${q.text}${refs(q.sources)}`);
    L.push('');
  }
  L.push('## 원본 기록 목록\n\n| 번호 | 입력 시각 | 기기 저장 | 유형 | 작성자 | 텍스트 출처 | 원본 SHA-256 |\n|---|---|---|---|---|---|---|');
  const to = { typed: '직접 입력', stt: '음성 인식', ocr: 'OCR' };
  events.forEach((e, i) => {
    const sha = e.file?.sha256 || e.sha256;
    L.push(`| E${i + 1} | ${local(e.captured_at)} | ${local(e.received_at)} | ${KIND[e.kind] || '파일'} | ${e.author} | ${to[e.text_origin] || '직접 입력'} | ${sha ? `\`${sha}\`` : '—'} |`);
  });
  L.push('\n---\n');
  L.push(`- 리비전 내용 SHA-256: \`${rev.content_sha256}\``);
  L.push(`- 감사 로그 해시 체인 검증: ${audit.intact ? '정상' : '**불일치 — 확인 필요**'}`);
  L.push('- 이 문서는 LabLog AI가 원본 기록으로부터 생성했습니다. AI 문장(◇)은 연구자의 검토를 거쳐야 하며 원본 기록을 대체하지 않습니다.');
  return `${L.join('\n')}\n`;
}

// ───────────── 백업 / 복원 ─────────────

const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
const dataUrlToBlob = async (url) => (await fetch(url)).blob();

/** 사진·음성 원본까지 포함한 전체 백업(JSON). */
export async function exportBackup() {
  const [experiments, events, revisions, audit] = await Promise.all(['experiments', 'events', 'revisions', 'audit']
    .map((s) => tx([s], 'readonly', (t) => reqP(t.objectStore(s).getAll()))));
  const evs = [];
  for (const e of events) {
    const { blob, ...rest } = e;
    evs.push(blob ? { ...rest, blob_data_url: await blobToDataUrl(blob), blob_type: blob.type } : rest);
  }
  return new Blob([JSON.stringify({ format: 'lablog-backup', version: 1, exported_at: new Date().toISOString(), experiments, events: evs, revisions, audit })], { type: 'application/json' });
}

/** 빈 기기에는 감사 로그까지 그대로 복원하고, 기존 데이터가 있으면 없는 기록만 병합한다. */
export async function importBackup(file, user) {
  const data = JSON.parse(await file.text());
  if (data.format !== 'lablog-backup') throw new Error('LabLog 백업 파일이 아닙니다');
  const events = [];
  for (const e of data.events) {
    const { blob_data_url: url, blob_type: type, ...rest } = e;
    if (url) {
      const blob = await dataUrlToBlob(url);
      rest.blob = new Blob([blob], { type: type || blob.type });
      if (rest.sha256 && (await db.sha256Hex(rest.blob)) !== rest.sha256) throw new Error(`백업의 원본 파일이 손상되었습니다 (${rest.id})`);
    }
    events.push(rest);
  }
  const existing = (await db.listExperiments()).length + (await db.listEvents()).length;
  let added = 0;
  await tx(['experiments', 'events', 'revisions', 'audit'], 'readwrite', async (t) => {
    for (const [store, rows] of [['experiments', data.experiments], ['events', events], ['revisions', data.revisions]]) {
      const os = t.objectStore(store);
      for (const r of rows) {
        if (existing && (await reqP(os.getKey(r.id))) !== undefined) continue;
        os.put(r);
        added++;
      }
    }
    if (!existing) for (const a of data.audit) t.objectStore('audit').put(a);
  });
  await db.appendAudit(user, existing ? 'backup.merge' : 'backup.restore', 'device', 'backup', { exported_at: data.exported_at, records: added });
  return { added, merged: !!existing };
}
