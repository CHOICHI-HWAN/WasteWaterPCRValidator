// LabLog AI — 오프라인 우선 로컬 저장소 + 동기화 대기열
//
// 모든 기록은 먼저 이 기기의 IndexedDB에 저장된다(인터넷·서버가 없어도 유실되지 않음).
// 이후 outbox(대기열)를 순서대로 서버에 전송하고, 서버 상태를 다시 받아 로컬을 갱신한다.

const DB_NAME = 'lablog';
const DB_VERSION = 3;
let dbPromise;
let deviceOnly = false;

/** 기기 전용 모드: 서버로 전송하지 않고 이 기기에만 저장(감사 로그도 기기에서 관리). */
export function setDeviceOnly(v) { deviceOnly = !!v; }
export const isDeviceOnly = () => deviceOnly;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('experiments', { keyPath: 'id' });
        const ev = db.createObjectStore('events', { keyPath: 'id' });
        ev.createIndex('experiment_id', 'experiment_id');
        db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
        db.createObjectStore('kv');
      }
      if (e.oldVersion < 2) {
        // 기기 전용 모드용: 실험일지 리비전과 해시 체인 감사 로그
        const rev = db.createObjectStore('revisions', { keyPath: 'id' });
        rev.createIndex('experiment_id', 'experiment_id');
        db.createObjectStore('audit', { keyPath: 'seq', autoIncrement: true });
      }
      if (e.oldVersion < 3) {
        // Dynamic Workflow/Form Engine: 환자·검체·시약Lot (감염병·검사방법 등 기준정보는 master/*.json)
        db.createObjectStore('patients', { keyPath: 'id' });
        const sp = db.createObjectStore('specimens', { keyPath: 'id' });
        sp.createIndex('patient_id', 'patient_id');
        const lot = db.createObjectStore('reagentLots', { keyPath: 'id' });
        lot.createIndex('product_id', 'product_id');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function tx(stores, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('transaction aborted'));
  }));
}

export const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const kv = {
  get: (k) => tx(['kv'], 'readonly', (t) => reqP(t.objectStore('kv').get(k))),
  set: (k, v) => tx(['kv'], 'readwrite', (t) => { t.objectStore('kv').put(v, k); }),
};

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // 비보안(http) 환경 대비
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** 현지 시간대 오프셋을 포함한 ISO 시각 (예: 2026-11-24T09:10:00.000+09:00) */
export function isoLocal(d = new Date()) {
  const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
}

export async function sha256Hex(data) {
  if (!crypto.subtle) return null; // http(비보안) 환경에서는 서버 해시만 사용
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : await data.arrayBuffer();
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// ───────────── 기기 감사 로그(해시 체인, 서버와 같은 방식) ─────────────

const GENESIS = '0'.repeat(64);
const auditHash = (prev, at, actor, action, entity, entityId, detail) =>
  sha256Hex([prev, at, actor, action, entity, entityId, detail].map((p) => `${p}\u001f`).join(''));

let auditQueue = Promise.resolve();
/** 감사 기록을 순서대로 추가한다(동시 호출도 체인이 끊기지 않도록 직렬화). */
export function appendAudit(actor, action, entity, entityId, detailObj) {
  auditQueue = auditQueue.then(async () => {
    const last = await tx(['audit'], 'readonly', (t) => reqP(t.objectStore('audit').openCursor(null, 'prev')).then((c) => c?.value));
    const prev = last?.hash || GENESIS;
    const at = new Date().toISOString();
    const detail = JSON.stringify(detailObj ?? null);
    const hash = await auditHash(prev, at, actor || '익명', action, entity, entityId, detail);
    await tx(['audit'], 'readwrite', (t) => { t.objectStore('audit').add({ at, actor: actor || '익명', action, entity, entity_id: entityId, detail, prev_hash: prev, hash }); });
  }).catch((e) => console.error('audit', e));
  return auditQueue;
}

export async function verifyAuditChain() {
  await auditQueue;
  const rows = await tx(['audit'], 'readonly', (t) => reqP(t.objectStore('audit').getAll()));
  let expected = GENESIS;
  for (const r of rows) {
    const h = await auditHash(r.prev_hash, r.at, r.actor, r.action, r.entity, r.entity_id, r.detail);
    if (r.prev_hash !== expected || h !== r.hash) return { entries: rows.length, intact: false, first_broken_seq: r.seq };
    expected = r.hash;
  }
  return { entries: rows.length, intact: true, first_broken_seq: null };
}

// ───────────── 조회 ─────────────

export const listExperiments = () => tx(['experiments'], 'readonly', (t) => reqP(t.objectStore('experiments').getAll()));
export const listEvents = () => tx(['events'], 'readonly', (t) => reqP(t.objectStore('events').getAll()));
export const getExperiment = (id) => tx(['experiments'], 'readonly', (t) => reqP(t.objectStore('experiments').get(id)));
export const outboxCount = () => tx(['outbox'], 'readonly', (t) => reqP(t.objectStore('outbox').count()));
export const listOutbox = () => tx(['outbox'], 'readonly', (t) => reqP(t.objectStore('outbox').getAll()));

// ───────────── 환자 · 검체 · 시약 Lot (기기 전용 모드는 서버 없이 로컬에만 둔다) ─────────────

export const listPatients = () => tx(['patients'], 'readonly', (t) => reqP(t.objectStore('patients').getAll()));
export const listSpecimens = (patientId) => tx(['specimens'], 'readonly', (t) => reqP(t.objectStore('specimens').index('patient_id').getAll(patientId)));
export const listReagentLots = (productId) => tx(['reagentLots'], 'readonly', (t) => reqP(t.objectStore('reagentLots').index('product_id').getAll(productId)));

/** 내부 환자번호가 이미 있으면 재사용하고, 없으면 새로 만든다. */
export async function findOrCreatePatient(internalNo, author) {
  const existing = (await listPatients()).find((p) => p.internal_no === internalNo);
  if (existing) return existing;
  const p = { id: newId(), internal_no: internalNo, created_at: isoLocal() };
  await tx(['patients'], 'readwrite', (t) => t.objectStore('patients').put(p));
  if (deviceOnly) await appendAudit(author, 'patient.create', 'patient', p.id, { internal_no: internalNo });
  return p;
}

export async function findOrCreateSpecimen(patientId, orgSpecimenNo, specimenType, author) {
  const existing = (await listSpecimens(patientId)).find((s) => s.org_specimen_no === orgSpecimenNo);
  if (existing) return existing;
  const s = { id: newId(), patient_id: patientId, org_specimen_no: orgSpecimenNo, specimen_type: specimenType || null, status: 'received', created_at: isoLocal() };
  await tx(['specimens'], 'readwrite', (t) => t.objectStore('specimens').put(s));
  if (deviceOnly) await appendAudit(author, 'specimen.create', 'specimen', s.id, { patient_id: patientId, org_specimen_no: orgSpecimenNo });
  return s;
}

export async function createReagentLot(productId, lotNo, expiryDate, author) {
  const lot = { id: newId(), product_id: productId, lot_no: lotNo, expiry_date: expiryDate, status: 'available', created_at: isoLocal() };
  await tx(['reagentLots'], 'readwrite', (t) => t.objectStore('reagentLots').put(lot));
  if (deviceOnly) await appendAudit(author, 'reagent_lot.create', 'reagent_lot', lot.id, { product_id: productId, lot_no: lotNo, expiry_date: expiryDate });
  return lot;
}

// ───────────── 로컬 우선 쓰기 + 대기열 ─────────────

export async function createExperiment({ title, purpose, specimen_id, disease_id, test_method_id, workflow_version, reagent_lot_id, equipment_id }, author) {
  const exp = {
    id: newId(), title, purpose: purpose || null,
    specimen_id: specimen_id || null, disease_id: disease_id || null, test_method_id: test_method_id || null,
    workflow_version: workflow_version || null, reagent_lot_id: reagent_lot_id || null, equipment_id: equipment_id || null,
    status: 'active', started_at: isoLocal(), created_at: isoLocal(), created_by: author, pending: !deviceOnly,
  };
  await tx(['experiments', 'outbox'], 'readwrite', (t) => {
    t.objectStore('experiments').put(exp);
    if (!deviceOnly) {
      t.objectStore('outbox').add({
        op: 'createExperiment', id: exp.id,
        payload: {
          id: exp.id, title, purpose: exp.purpose, specimen_id: exp.specimen_id, disease_id: exp.disease_id,
          test_method_id: exp.test_method_id, workflow_version: exp.workflow_version, reagent_lot_id: exp.reagent_lot_id,
          equipment_id: exp.equipment_id, started_at: exp.started_at,
        },
      });
    }
  });
  if (deviceOnly) {
    await appendAudit(author, 'experiment.create', 'experiment', exp.id, {
      title, purpose: exp.purpose, specimen_id: exp.specimen_id, disease_id: exp.disease_id,
      test_method_id: exp.test_method_id, reagent_lot_id: exp.reagent_lot_id,
    });
  }
  return exp;
}

/** 원본 기록 저장. blob은 서버 전송 전까지 이 기기에 보관된다. */
export async function createEvent({ experiment_id, kind, text, text_origin = 'typed', measurement = null, form_field_key = null, captured_at, blob = null, file_name = null }, author) {
  const ev = {
    id: newId(), experiment_id: experiment_id || null, kind, text: text || null, text_origin, measurement, form_field_key,
    captured_at: captured_at || isoLocal(), received_at: deviceOnly ? isoLocal() : null, author, file: null, retracted_at: null,
    pending: !deviceOnly, blob, file_name: file_name || (blob ? `${kind}-${Date.now()}` : null),
    sha256: blob ? await sha256Hex(blob) : null,
  };
  await tx(['events', 'outbox'], 'readwrite', (t) => {
    t.objectStore('events').put(ev);
    if (!deviceOnly) t.objectStore('outbox').add({ op: 'createEvent', id: ev.id });
  });
  if (deviceOnly) {
    await appendAudit(author, 'event.create', 'event', ev.id, {
      experiment_id: ev.experiment_id, kind, text_sha256: ev.text ? await sha256Hex(ev.text) : null, file_sha256: ev.sha256, captured_at: ev.captured_at,
    });
  }
  return ev;
}

export async function assignEvent(id, experiment_id, actor) {
  let from;
  await tx(['events', 'outbox'], 'readwrite', async (t) => {
    const s = t.objectStore('events');
    const ev = await reqP(s.get(id));
    if (!ev) return;
    from = ev.experiment_id;
    ev.experiment_id = experiment_id || null;
    s.put(ev);
    if (!deviceOnly) t.objectStore('outbox').add({ op: 'assignEvent', id, payload: { experiment_id: experiment_id || null } });
  });
  if (deviceOnly) await appendAudit(actor, 'event.assign', 'event', id, { from: from ?? null, to: experiment_id || null });
}

export async function retractEvent(id, reason, actor) {
  await tx(['events', 'outbox'], 'readwrite', async (t) => {
    const s = t.objectStore('events');
    const ev = await reqP(s.get(id));
    if (!ev) return;
    ev.retracted_at = isoLocal();
    ev.retract_reason = reason;
    s.put(ev);
    if (!deviceOnly) t.objectStore('outbox').add({ op: 'retractEvent', id, payload: { reason } });
  });
  if (deviceOnly) await appendAudit(actor, 'event.retract', 'event', id, { reason });
}

/** 서버가 거부해 보류된 전송을 다시 대기열로 되돌린다. */
export async function retryFailed() {
  const ops = (await listOutbox()).filter((o) => o.failed);
  await tx(['outbox'], 'readwrite', (t) => {
    for (const op of ops) { delete op.failed; t.objectStore('outbox').put(op); }
  });
}

// ───────────── 동기화 ─────────────

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = 'GET', json, body, user } = {}) {
  const headers = { 'x-lablog-user': encodeURIComponent(user || '') };
  if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
  let res;
  try {
    res = await fetch(path, { method, headers, body });
  } catch (e) {
    throw new ApiError(0, '서버에 연결할 수 없습니다');
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `HTTP ${res.status}`);
  return data;
}

async function sendOp(op, user) {
  switch (op.op) {
    case 'createExperiment':
      return api('/api/experiments', { method: 'POST', json: op.payload, user });
    case 'createEvent': {
      const ev = await tx(['events'], 'readonly', (t) => reqP(t.objectStore('events').get(op.id)));
      if (!ev) return null;
      const fd = new FormData();
      fd.append('meta', JSON.stringify({
        id: ev.id, experiment_id: ev.experiment_id, kind: ev.kind, text: ev.text, text_origin: ev.text_origin,
        measurement: ev.measurement, form_field_key: ev.form_field_key, captured_at: ev.captured_at, sha256: ev.sha256,
      }));
      if (ev.blob) fd.append('file', ev.blob, ev.file_name || 'file');
      return api('/api/events', { method: 'POST', body: fd, user });
    }
    case 'assignEvent':
      return api(`/api/events/${op.id}`, { method: 'PATCH', json: op.payload, user });
    case 'retractEvent':
      return api(`/api/events/${op.id}/retract`, { method: 'POST', json: op.payload, user });
    default:
      return null;
  }
}

let syncing = null;

/** 대기열 전송 → 서버 상태 반영. 네트워크 오류 시 다음 기회에 재시도. */
export function sync(user) {
  if (syncing) return syncing;
  syncing = (async () => {
    const report = { sent: 0, failed: [], online: true };
    const ops = await listOutbox();
    for (const op of ops) {
      if (op.failed) continue;
      try {
        const result = await sendOp(op, user);
        await tx(['outbox', 'events', 'experiments'], 'readwrite', (t) => {
          t.objectStore('outbox').delete(op.seq);
          if (result && op.op === 'createExperiment') t.objectStore('experiments').put(result);
          if (result && op.op !== 'createExperiment') t.objectStore('events').put(result); // 서버 확정본으로 교체(로컬 blob 해제)
        });
        report.sent++;
      } catch (e) {
        if (e.status === 0 || e.status >= 500) { report.online = e.status !== 0; break; }
        // 4xx: 재시도해도 같은 결과이므로 실패로 표시하고 사용자에게 알림
        op.failed = e.message;
        await tx(['outbox'], 'readwrite', (t) => { t.objectStore('outbox').put(op); });
        report.failed.push({ op: op.op, id: op.id, error: e.message });
      }
    }
    if (report.online) {
      try {
        const snap = await api('/api/snapshot', { user });
        const pendingIds = new Set((await listOutbox()).map((o) => o.id));
        await tx(['experiments', 'events'], 'readwrite', (t) => {
          for (const x of snap.experiments) if (!pendingIds.has(x.id)) t.objectStore('experiments').put(x);
          for (const x of snap.events) if (!pendingIds.has(x.id)) t.objectStore('events').put(x);
        });
      } catch (e) {
        report.online = false;
      }
    }
    return report;
  })().finally(() => { syncing = null; });
  return syncing;
}
