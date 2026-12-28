// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내부정도관리 탭: 시약 / 인력 / 장비 3종을 각각 "계획"과 "평가결과"로 나눠 입력해 미리보기·HWPX로 내보낸다.
// 계획: 지금까지처럼 바로 입력해서 문서로 만든다.
// 평가결과: 계획서(HWPX)를 첨부(참고용 — 내용을 다시 읽지는 않고 파일명만 남김)하고, 시약의 경우 .eds 파일을 올리면
// 실제 증폭 결과 요약을 더해서 의견·판정과 함께 하나의 평가결과서로 만든다.
// 임시저장(이 브라우저 + 로그인 시 서버 30일)과 영구저장(승인된 모두에게 공개, 되돌릴 수 없음)을 모두 지원한다.
import { parseMasterPlanHwpx } from './qc-import.js';
import { buildMasterPlanModel, MASTER_CATEGORIES, buildReagentModel, buildPersonnelModel, buildEquipmentModel, buildEvalModel, compareGroups, renderPages, buildHwpx } from './qc-report.js';
import { readEds, summarize } from './eds.js';
import { SOP_DISEASES } from './sop-data.js';
import {
  available as qcCloudAvailable,
  pushDraft, deleteDraftRemote, pullDrafts,
  pushShared, pullShared,
  noteReagentName, listReagentNames,
} from './qc-cloud.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeName = (s) => String(s ?? '').replace(/[\\/:*?"<>|]/g, '_');
const newId = () => (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const fmtTime = (iso) => {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function wireDateField($, idText, idPick) {
  $(idText).value = todayStr();
  $(idPick).value = todayStr();
  $(idPick).addEventListener('input', () => {
    if (DATE_RE.test($(idPick).value)) { $(idText).value = $(idPick).value; $(idText).classList.remove('bad'); }
  });
  $(idText).addEventListener('blur', () => {
    const v = $(idText).value.trim();
    $(idText).classList.toggle('bad', v !== '' && !DATE_RE.test(v));
    if (DATE_RE.test(v)) $(idPick).value = v;
  });
}

// 계획(각 topic)의 "평가기준"(정성/정량/정성+정량)에 따라 정성 일치율·정량분석 방법별 판정기준치 칸을 보여 준다.
// p는 'qcrPlan'/'qcpPlan'/'qcePlan' — index.html의 id가 모두 이 접두사를 쓴다.
function wireCriteriaDetail($, p) {
  function refreshQuantMethod() {
    const m = $(`${p}QuantMethod`).value;
    $(`${p}QuantCvWrap`).hidden = m !== 'CV';
    $(`${p}QuantSdWrap`).hidden = m !== 'SD';
    $(`${p}QuantTtestWrap`).hidden = m !== 'ttest';
    $(`${p}QuantAnovaWrap`).hidden = m !== 'ANOVA';
  }
  function refresh() {
    const c = $(`${p}Criteria`).value;
    $(`${p}QualBlock`).hidden = c !== '정성평가' && c !== '정성+정량평가';
    $(`${p}QuantBlock`).hidden = c !== '정량평가' && c !== '정성+정량평가';
    refreshQuantMethod();
  }
  $(`${p}Criteria`).addEventListener('change', refresh);
  $(`${p}QuantMethod`).addEventListener('change', refreshQuantMethod);
  refresh();
  return { refresh };
}

// ---------- 임시저장(이 브라우저 + 로그인 시 서버 30일) / 영구저장(공유, 되돌릴 수 없음) 공용 ----------
function wireStore($, kind, prefix, { collectData, applyData }) {
  const DRAFT_KEY = `qc.${kind}.drafts.v1`;
  let activeId = null;
  const loadDrafts = () => { try { const a = JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
  const saveDrafts = (arr) => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(arr)); } catch { /* 저장 공간 부족 등은 무시 */ } };

  function renderDraftList() {
    const host = $(`${prefix}_draftList`); if (!host) return;
    const list = loadDrafts().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    if (!list.length) { host.innerHTML = '<p class="logrec-empty">아직 임시저장한 문서가 없어요.</p>'; return; }
    host.innerHTML = list.map((rec) => `
      <div class="logrec-item${rec.id === activeId ? ' on' : ''}" data-open="${esc(rec.id)}" role="button" tabindex="0">
        <div class="lr-main"><div class="lr-title">${esc(rec.data.author || '(이름 없음)')} · ${esc(rec.data.date || '')}</div><div class="lr-sub">마지막 저장 ${fmtTime(rec.updatedAt)}</div></div>
        <button type="button" class="lr-del" data-copy="${esc(rec.id)}" title="이 문서를 복사해서 새 문서로 고쳐 쓰기">📄 복사</button>
        <button type="button" class="lr-del" data-del="${esc(rec.id)}" title="목록에서 삭제">✕</button>
      </div>`).join('');
  }
  // 기존 문서를 복사해 새 임시저장으로 만들고 바로 열어 준다(원본은 그대로, 날짜가 있으면 오늘로).
  async function copyDraft(id) {
    const rec = loadDrafts().find((r) => r.id === id); if (!rec) return;
    const data = JSON.parse(JSON.stringify(rec.data));
    if ('date' in data) data.date = todayStr();
    const now = new Date().toISOString(), nid = newId();
    saveDrafts([...loadDrafts(), { id: nid, data, updatedAt: now }]);
    activeId = nid; await applyData(data); renderDraftList();
    if (qcCloudAvailable()) pushDraft(kind, nid, data);
    const host = $(`${prefix}_draftList`); if (host) host.insertAdjacentHTML('afterbegin', '<p class="note" style="margin:0 0 8px">📄 복사본을 열었어요. 위 입력칸을 고쳐서 💾 임시저장을 눌러 주세요(원본은 그대로예요).</p>');
  }
  async function saveDraft() {
    const drafts = loadDrafts(); const now = new Date().toISOString(); const data = collectData();
    if (activeId) {
      const rec = drafts.find((r) => r.id === activeId);
      if (rec) { rec.data = data; rec.updatedAt = now; } else drafts.push({ id: activeId, data, updatedAt: now });
    } else { activeId = newId(); drafts.push({ id: activeId, data, updatedAt: now }); }
    saveDrafts(drafts); renderDraftList();
    if (qcCloudAvailable()) pushDraft(kind, activeId, data);
    return activeId;
  }
  async function openDraft(id) {
    const rec = loadDrafts().find((r) => r.id === id); if (!rec) return;
    activeId = id; await applyData(rec.data); renderDraftList();
  }
  function removeDraft(id) {
    saveDrafts(loadDrafts().filter((r) => r.id !== id));
    if (activeId === id) activeId = null;
    renderDraftList();
    if (qcCloudAvailable()) deleteDraftRemote(id);
  }
  // 서버(본인 백업 + 팀 공유)의 임시저장을 이 기기와 합친다: 더 최근에 저장된 쪽을 따르고, 이 기기에만 있거나 더 최신이면 서버에 올린다.
  async function syncDrafts() {
    if (!qcCloudAvailable()) return;
    const remote = await pullDrafts(kind);
    const local = loadDrafts();
    if (!remote.length && !local.length) return;
    const byId = new Map(local.map((r) => [r.id, r]));
    let changed = false;
    for (const r of remote) {
      const loc = byId.get(r.id);
      if (!loc || (r.updatedAt || '') > (loc.updatedAt || '')) { byId.set(r.id, { id: r.id, data: r.data, updatedAt: r.updatedAt }); changed = true; }
    }
    const merged = [...byId.values()];
    if (changed) { saveDrafts(merged); renderDraftList(); }
    const rem = new Map(remote.map((r) => [r.id, r]));
    merged.forEach((r) => { const x = rem.get(r.id); if (!x || (r.updatedAt || '') > (x.updatedAt || '')) pushDraft(kind, r.id, r.data); });
  }
  function newDraft() { activeId = null; applyData({}); renderDraftList(); }

  async function renderSharedList() {
    const host = $(`${prefix}_sharedList`); if (!host) return;
    host.innerHTML = '<p class="logrec-empty">불러오는 중…</p>';
    const list = await pullShared(kind);
    if (!list.length) { host.innerHTML = '<p class="logrec-empty">아직 영구저장된 문서가 없어요.</p>'; return; }
    host.innerHTML = list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).map((rec) => `
      <div class="logrec-item" data-sopen="${esc(rec.id)}" role="button" tabindex="0">
        <div class="lr-main"><div class="lr-title">${esc(rec.data.author || '(이름 없음)')} · ${esc(rec.data.date || '')}</div><div class="lr-sub">${esc(rec.ownerName || '')} · ${fmtTime(rec.createdAt)}</div></div>
      </div>`).join('');
  }
  async function saveShared() {
    if (!confirm('완성된 문서로 영구저장해서 승인된 다른 사람도 볼 수 있게 할까요? 되돌릴 수 없어요.')) return;
    try {
      await pushShared(kind, collectData());
      await renderSharedList();
    } catch (e) { alert('영구저장 실패: ' + e.message); }
  }

  if ($(`${prefix}_draftList`)) renderDraftList();
  syncDrafts();
  window.addEventListener('authtools', () => syncDrafts()); // 로그인·팀 배정이 확인된 뒤 다시 맞춘다
  if ($(`${prefix}_saveDraft`)) $(`${prefix}_saveDraft`).addEventListener('click', saveDraft);
  if ($(`${prefix}_newDraft`)) $(`${prefix}_newDraft`).addEventListener('click', newDraft);
  if ($(`${prefix}_draftList`)) $(`${prefix}_draftList`).addEventListener('click', (e) => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { e.stopPropagation(); copyDraft(cp.dataset.copy); return; }
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); if (confirm('이 임시저장을 지울까요? 되돌릴 수 없어요.')) removeDraft(del.dataset.del); return; }
    const open = e.target.closest('[data-open]');
    if (open) openDraft(open.dataset.open);
  });
  if ($(`${prefix}_saveShared`)) $(`${prefix}_saveShared`).addEventListener('click', saveShared);
  if ($(`${prefix}_sharedList`)) {
    renderSharedList();
    $(`${prefix}_sharedList`).addEventListener('click', async (e) => {
      const open = e.target.closest('[data-sopen]'); if (!open) return;
      const list = await pullShared(kind);
      const rec = list.find((r) => r.id === open.dataset.sopen);
      if (rec) { activeId = null; await applyData(rec.data); renderDraftList(); } // 공유 문서를 열면 복사본으로 시작(저장해도 다른 임시저장을 덮어쓰지 않음)
    });
  }
  return { saveDraft, saveShared, newDraft };
}

// ---------- 시약: 간편 입력 + 스프레드시트(추출시약/증폭시약 × 기존/신규) — 시약명은 검색·선택 가능 ----------
// 추출시약·증폭시약은 성질이 다른 시약이라 자동완성 목록(datalist)도 섞이지 않게 kind별로 따로 둔다.
const STARTER_REAGENT_NAMES = {
  ext: ['Qiagen QIAamp Viral RNA Mini Kit', 'Promega Maxwell RSC Viral Total Nucleic Acid Kit'],
  amp: ['RealStar Filovirus Screen RT-PCR Kit', 'Thermo Fisher TaqPath COVID-19 Kit'],
};
const REAGENT_DATALIST = { ext: 'qcrReagentNamesExt', amp: 'qcrReagentNamesAmp' };
const REAGENT_COLUMNS = [{ title: '시약명', width: 240, nameCol: true }, { title: 'Lot', width: 140 }, { title: 'Expire date (YYYY-MM-DD)', width: 190 }];
const REAGENT_SHEETS = [
  { id: 'qcrExtOld', kind: 'ext', title: '추출시약 - 기존', example: '예) QIAamp Viral RNA Mini kit, LOT2026B, 2027-03-31',
    columns: REAGENT_COLUMNS, sample: [['QIAamp Viral RNA Mini kit (가상 예시)', 'LOT2026B', '2027-03-31']] },
  { id: 'qcrExtNew', kind: 'ext', title: '추출시약 - 신규', example: '',
    columns: REAGENT_COLUMNS, sample: [['NucleoMag 96 Virus kit (가상 예시)', 'LOT2026C', '2028-01-31']] },
  { id: 'qcrAmpOld', kind: 'amp', title: '증폭시약 - 기존', example: '예) RealStar Filovirus Screen RT-PCR Kit, LOT2026D, 2027-03-31',
    columns: REAGENT_COLUMNS, sample: [['RealStar Filovirus Screen RT-PCR Kit (가상 예시)', 'LOT2026D', '2027-03-31']] },
  { id: 'qcrAmpNew', kind: 'amp', title: '증폭시약 - 신규', example: '',
    columns: REAGENT_COLUMNS, sample: [['PowerChek SARS-CoV-2 Real-time PCR kit (가상 예시)', 'LOT2026E', '2028-01-31']] },
];

// ---------- 전체 계획서(큰 틀): 검사인력·장비·시약 관리계획을 정리 ----------
// 각 대상(검사인력/장비/시약)을 반복해서 적지 않도록 따로따로 된 표로 입력받고, 각 표마다 행을 하나씩 추가할 수 있게 한다.
// (관리대상 칸은 보고서를 만들 때만 앞에 붙여서 하나의 표로 합친다 — buildMasterPlanModel 참고)
const MASTER_SHEET_COLUMNS = [
  { title: '관리시점', width: 130 },
  { title: '평가주기', width: 110 },
  { title: '평가물질', width: 170 },
  { title: '평가방법', width: 300 },
  { title: '결과 판정기준', width: 220 },
  { title: '부적합시 조치사항', width: 220 },
];
function masterCatBlankRows() { return [MASTER_SHEET_COLUMNS.map(() => '')]; }

function initMasterPlan({ $, saveBlob }) {
  wireDateField($, 'qcMasterDate', 'qcMasterDatePick');
  const sheets = new Map();

  function buildSheet(cat) {
    const host = $(`qcMasterSheetHost_${cat.key}`);
    if (typeof jspreadsheet === 'undefined') { host.innerHTML = '<p class="note">스프레드시트 라이브러리를 불러오지 못했어요. 새로고침해 주세요.</p>'; return; }
    const cols = MASTER_SHEET_COLUMNS.map((c) => ({ type: 'text', title: c.title, width: c.width }));
    const r = jspreadsheet(host, {
      worksheets: [{
        data: masterCatBlankRows(),
        columns: cols,
        minDimensions: [cols.length, 1],
        allowInsertRow: true, allowDeleteRow: true, allowInsertColumn: false, allowDeleteColumn: false,
        allowRenameColumn: false, allowComments: false, columnSorting: false, columnDrag: false, rowDrag: false, search: false, tableOverflow: false, wordWrap: true,
      }],
      toolbar: false,
    });
    const sheet = Array.isArray(r) ? r[0] : r.worksheets?.[0] ?? r;
    sheet?.hideIndex?.();
    sheets.set(cat.key, sheet);
  }
  MASTER_CATEGORIES.forEach(buildSheet);

  $('qcMasterCats').addEventListener('click', (e) => {
    const addKey = e.target.closest('[data-madd]')?.dataset.madd;
    if (addKey) { sheets.get(addKey)?.insertRow(); return; }
    const clearKey = e.target.closest('[data-mclear]')?.dataset.mclear;
    if (clearKey) { if (confirm('이 표의 내용을 모두 지울까요? 되돌릴 수 없어요.')) sheets.get(clearKey)?.setData(masterCatBlankRows()); }
  });

  function collectData() {
    const cats = {};
    MASTER_CATEGORIES.forEach((cat) => { cats[cat.key] = sheets.get(cat.key)?.getData() ?? masterCatBlankRows(); });
    return {
      date: $('qcMasterDate').value,
      author: $('qcMasterAuthor').value.trim(),
      dept: $('qcMasterDept').value.trim(),
      labManager: $('qcMasterLabManager').value.trim(),
      opManager: $('qcMasterOpManager').value.trim(),
      disease: $('qcMasterDisease').value.trim(),
      testMethod: $('qcMasterTestMethod').value.trim(),
      cats,
      notes: Object.fromEntries(MASTER_CATEGORIES.map((c) => [c.key, $(`qcMasterNote_${c.key}`).value.trim()])),
      relatedDocs: $('qcMasterRelatedDocs').value.trim(),
    };
  }
  // 예전(한 표에 검사인력·장비·시약을 반복해서 적던) 형식으로 저장된 임시저장을 새 형식으로 옮겨 준다.
  function migrateOldRows(rows) {
    const labelToKey = Object.fromEntries(MASTER_CATEGORIES.map((c) => [c.label, c.key]));
    const cats = {}; MASTER_CATEGORIES.forEach((c) => { cats[c.key] = []; });
    let lastKey = null;
    (rows || []).forEach((r) => {
      const key = labelToKey[r[0]] ?? lastKey;
      if (!key) return;
      lastKey = key;
      cats[key].push(r.slice(1));
    });
    return cats;
  }
  async function applyData(data) {
    $('qcMasterDate').value = data.date || todayStr();
    $('qcMasterDatePick').value = DATE_RE.test($('qcMasterDate').value) ? $('qcMasterDate').value : todayStr();
    $('qcMasterAuthor').value = data.author || '';
    $('qcMasterDept').value = data.dept || '';
    $('qcMasterLabManager').value = data.labManager || '';
    $('qcMasterOpManager').value = data.opManager || '';
    $('qcMasterDisease').value = data.disease || '';
    $('qcMasterTestMethod').value = data.testMethod || '';
    const cats = data.cats ?? migrateOldRows(data.rows);
    MASTER_CATEGORIES.forEach((cat) => {
      // 평가주기 칸이 생기기 전에 저장된 문서(5칸)는 관리시점 뒤에 빈 평가주기 칸을 끼워 넣는다
      const rows = (cats?.[cat.key] || []).map((r) => (r.length === 5 ? [r[0], '', ...r.slice(1)] : r));
      sheets.get(cat.key)?.setData(rows.length ? rows : masterCatBlankRows());
      $(`qcMasterNote_${cat.key}`).value = data.notes?.[cat.key] || '';
    });
    $('qcMasterRelatedDocs').value = data.relatedDocs || '';
  }
  function name() { return safeName(`내부정도관리_계획서_${($('qcMasterDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildMasterPlanModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}.hwpx`);
  }
  const store = wireStore($, 'master-plan', 'qcMaster', { collectData, applyData });
  // 이전에 내보낸(또는 한글에서 고쳐 저장한) 계획서 HWPX를 불러와 새 문서로 열고, 고쳐서 다시 저장·내보내기
  $('qcMasterImportBtn').addEventListener('click', () => $('qcMasterImportFile').click());
  $('qcMasterImportFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    const msg = $('qcMasterExpMsg'); msg.textContent = '';
    if (!file) return;
    try {
      if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
      if (!/\.hwpx$/i.test(file.name)) throw new Error('.hwpx 파일을 골라 주세요.');
      const data = await parseMasterPlanHwpx(await file.arrayBuffer(), JSZip);
      if (!confirm('지금 입력한 내용은 이 파일 내용으로 바뀌어요(새 문서로 열려요). 불러올까요?')) return;
      await store.newDraft(); await applyData(data);
      msg.textContent = `📂 ${file.name}을 불러왔어요. 고친 뒤 💾 임시저장이나 HWPX 내보내기를 눌러 주세요. (재개정일은 파일에 적힌 날짜 그대로예요)`;
    } catch (err) { msg.textContent = '불러오지 못했어요: ' + err.message; }
  });
  return { report, exportHwpx, name, collectData };
}

function initReagentPlan({ $, saveBlob }) {
  const sheets = new Map();
  let mode = 'simple';
  // loadReagentTest가 "이 시약은 아예 입력 안 된 상태"로 비워 둔 표(간편 입력에서 빈 줄 1개도 안 보이게).
  // jspreadsheet의 minDimensions가 getData()를 늘 1행 이상으로 돌려주기 때문에 행 수만으로는 구분이 안 돼 따로 표시해 둔다.
  const emptyForced = new Set();
  wireDateField($, 'qcrDate', 'qcrDatePick');

  const reagentNames = { ext: new Set(STARTER_REAGENT_NAMES.ext), amp: new Set(STARTER_REAGENT_NAMES.amp) };
  function refreshDatalist(kind) {
    $(REAGENT_DATALIST[kind]).innerHTML = [...reagentNames[kind]].map((n) => `<option value="${esc(n)}">`).join('');
  }
  refreshDatalist('ext'); refreshDatalist('amp');
  if (qcCloudAvailable()) {
    ['ext', 'amp'].forEach((kind) => {
      listReagentNames(kind).then((names) => { names.forEach((n) => reagentNames[kind].add(n)); refreshDatalist(kind); });
    });
  }

  function padded(spec, rows, min = 1) {
    const base = rows.map((r) => r.slice(0, spec.columns.length));
    while (base.length < min) base.push(spec.columns.map(() => ''));
    return base;
  }

  function buildSheet(spec) {
    const host = document.getElementById(`${spec.id}_sheet`);
    if (typeof jspreadsheet === 'undefined') { host.innerHTML = '<p class="note">스프레드시트 라이브러리를 불러오지 못했어요. 새로고침해 주세요.</p>'; return; }
    const cols = spec.columns.map((c) => ({ type: 'text', title: c.title, width: c.width }));
    const r = jspreadsheet(host, {
      worksheets: [{
        data: padded(spec, []),
        columns: cols,
        minDimensions: [cols.length, 1],
        allowInsertRow: true, allowDeleteRow: true, allowInsertColumn: false, allowDeleteColumn: false,
        allowRenameColumn: false, allowComments: false, columnSorting: false, columnDrag: false, rowDrag: false, search: false, tableOverflow: false, wordWrap: true,
      }],
      toolbar: false,
    });
    sheets.set(spec.id, Array.isArray(r) ? r[0] : r.worksheets?.[0] ?? r);
    host.addEventListener('mouseup', () => setTimeout(() => { if (mode === 'simple') renderSimple(spec); }, 30));
    host.addEventListener('keyup', () => setTimeout(() => { if (mode === 'simple') renderSimple(spec); }, 30));
  }

  function renderSimple(spec) {
    const host = document.getElementById(`${spec.id}_simple`);
    const card = host.closest('section.card');
    if (card) card.hidden = emptyForced.has(spec.id); // 테스트에서 비교 대상이 아닌 칸은 아예 숨김
    if (emptyForced.has(spec.id)) { host.innerHTML = ''; return; }
    const rows = sheets.get(spec.id)?.getData() ?? [];
    host.innerHTML = rows.map((row, ri) => `
      <div class="simple-row">
        <div class="simple-row-head"><b>#${ri + 1}</b><button type="button" class="linkbtn" data-delrow="${spec.id}" data-ri="${ri}">✕ 삭제</button></div>
        <div class="row">${spec.columns.map((c, ci) => {
          const name = `${spec.id}__${ri}__${ci}`;
          if (c.nameCol) return `<label>${esc(c.title)}<input class="txt" list="${REAGENT_DATALIST[spec.kind]}" data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}" placeholder="입력하면 검색돼요"></label>`;
          return `<label>${esc(c.title)}<input class="txt" data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}"></label>`;
        }).join('')}</div>
      </div>`).join('');
  }

  function cellChanged(e) {
    const input = e.target.closest('[data-cell]');
    if (!input) return;
    emptyForced.delete(input.dataset.cell);
    sheets.get(input.dataset.cell)?.setValueFromCoords(+input.dataset.ci, +input.dataset.ri, input.value, true);
  }

  function clearSheet(spec) {
    emptyForced.delete(spec.id);
    sheets.get(spec.id)?.setData(padded(spec, []));
    if (mode === 'simple') renderSimple(spec);
  }

  // loadReagentTest 전용: 빈 줄 하나 남기지 않고 아예 0행으로(해당 시약이 "입력 안 됨" 상태로 보이게).
  function clearSheetEmpty(spec) {
    emptyForced.add(spec.id);
    sheets.get(spec.id)?.setData(padded(spec, [], 0));
    if (mode === 'simple') renderSimple(spec);
  }

  function loadSample() {
    REAGENT_SHEETS.forEach((s) => { emptyForced.delete(s.id); sheets.get(s.id)?.setData(padded(s, s.sample)); if (mode === 'simple') renderSimple(s); });
  }

  // 추출/증폭시약테스트: 비교하려는 쪽(추출 또는 증폭)만 기존·신규를 넣고, 나머지 한쪽은 기존만 넣어 변수를 고정한다
  // (신규 쪽을 비워 둬야 "그 시약만 바꿨을 때"를 비교할 수 있다. 바꾸지 않는 쪽의 신규 칸은 아예 입력 안 한 상태로 둔다).
  function loadReagentTest(which) {
    const fillSheet = (id) => { const s = REAGENT_SHEETS.find((s) => s.id === id); emptyForced.delete(id); sheets.get(id)?.setData(padded(s, s.sample)); if (mode === 'simple') renderSimple(s); };
    if (which === 'ext') {
      fillSheet('qcrExtOld'); fillSheet('qcrExtNew'); fillSheet('qcrAmpOld');
      clearSheetEmpty(REAGENT_SHEETS.find((s) => s.id === 'qcrAmpNew'));
    } else {
      fillSheet('qcrAmpOld'); fillSheet('qcrAmpNew'); fillSheet('qcrExtOld');
      clearSheetEmpty(REAGENT_SHEETS.find((s) => s.id === 'qcrExtNew'));
    }
  }

  function setMode(next) {
    mode = next;
    $('qcrTabSimple').classList.toggle('on', mode === 'simple');
    $('qcrTabSheet').classList.toggle('on', mode === 'sheet');
    REAGENT_SHEETS.forEach((s) => {
      $(`${s.id}_simple`).closest('.io-simple').hidden = mode !== 'simple';
      $(`${s.id}_sheet`).closest('.io-sheet').hidden = mode !== 'sheet';
      if (mode === 'simple') renderSimple(s);
    });
  }

  $('qcrSheets').innerHTML = REAGENT_SHEETS.map((s) => `
    <section class="card">
      <div class="chead"><h2>${esc(s.title)}</h2>${s.example ? `<span class="hint">${esc(s.example)}</span>` : ''}</div>
      <div class="io-simple"><div id="${s.id}_simple"></div></div>
      <div class="io-sheet" hidden><div class="scroll" id="${s.id}_sheet"></div></div>
      <div class="row" style="margin-top:10px">
        <button type="button" data-add="${s.id}">➕ 행 추가</button>
        <button type="button" data-clear="${s.id}">🗑️ 지우기</button>
      </div>
    </section>`).join('');

  REAGENT_SHEETS.forEach(buildSheet);
  setMode('simple');

  // 감염병 선택(SOP 참고): 급수를 먼저 골라도 되지만, 의무는 아니다 — 감염병을 입력·선택하면 급수를 자동으로 맞춰 준다.
  // 검사법을 고르면(현재는 유전자검출검사법 하나) 그 검사법에 등록된 감염병만 입력·검색(datalist) 또는 목록에서 고를 수 있다.
  // 고른 감염병의 추출/증폭시약을 추출시약·증폭시약의 기존/신규 표에 한 번에 담을 수 있게 버튼을 보여 준다.
  const diseaseLabel = (d) => d.subtype ? `${d.disease} (${d.subtype})` : d.disease;
  function refreshDiseaseList() {
    const grade = $('qcrGrade').value;
    const method = $('qcrTestMethod').value;
    const names = [...new Set(SOP_DISEASES.filter((d) => (!grade || d.grade === grade) && d.method === method).map(diseaseLabel))];
    $('qcrDiseaseList').innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
  }
  refreshDiseaseList();
  function addReagentRow(sheetId, text) {
    const sheet = sheets.get(sheetId); if (!sheet || !text) return;
    const rows = sheet.getData();
    let ri = rows.findIndex((r) => !r.some((v) => String(v ?? '').trim()));
    if (ri < 0) { sheet.insertRow(); ri = sheet.getData().length - 1; }
    sheet.setValueFromCoords(0, ri, text, true);
    if (mode === 'simple') renderSimple(REAGENT_SHEETS.find((s) => s.id === sheetId));
  }
  function renderDiseaseInfo() {
    const name = $('qcrDisease').value.trim();
    const grade = $('qcrGrade').value;
    const method = $('qcrTestMethod').value;
    let d = SOP_DISEASES.find((d) => (!grade || d.grade === grade) && d.method === method && diseaseLabel(d) === name);
    if (!d) d = SOP_DISEASES.find((d) => d.method === method && diseaseLabel(d) === name); // 급수가 안 맞아도 이름으로 찾아 급수를 맞춰 준다
    if (d && $('qcrGrade').value !== d.grade) { $('qcrGrade').value = d.grade; refreshDiseaseList(); }
    const host = $('qcrDiseaseInfo');
    if (!d) { host.innerHTML = ''; return; }
    const part = (label, opts, oldId, newId) => {
      if (!opts.length) return `<span>${esc(label)}: SOP에 등록된 시약 없음</span>`;
      return opts.map((o) => {
        const text = o.maker ? `${o.name} (${o.maker})` : o.name;
        return `<span>${esc(label)}: ${esc(text)} <button type="button" class="linkbtn" data-dis-add="${oldId}" data-dis-text="${esc(text)}">기존시약에 담기</button> <button type="button" class="linkbtn" data-dis-add="${newId}" data-dis-text="${esc(text)}">신규시약에 담기</button></span>`;
      }).join('<br>');
    };
    host.innerHTML = `${esc(d.grade)} · ${esc(diseaseLabel(d))} · ${esc(d.method)}<br>${part('추출시약', d.ext, 'qcrExtOld', 'qcrExtNew')}<br>${part('증폭시약', d.amp, 'qcrAmpOld', 'qcrAmpNew')}`;
  }
  $('qcrGrade').addEventListener('change', () => { refreshDiseaseList(); renderDiseaseInfo(); });
  $('qcrTestMethod').addEventListener('change', () => { refreshDiseaseList(); $('qcrDisease').value = ''; renderDiseaseInfo(); });
  $('qcrDisease').addEventListener('input', renderDiseaseInfo);
  $('qcrDiseaseInfo').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dis-add]'); if (!btn) return;
    addReagentRow(btn.dataset.disAdd, btn.dataset.disText);
  });

  $('qcrTabSimple').addEventListener('click', () => setMode('simple'));
  $('qcrTabSheet').addEventListener('click', () => setMode('sheet'));
  $('qcrSample').addEventListener('click', loadSample);
  $('qcrTestExt').addEventListener('click', () => loadReagentTest('ext'));
  $('qcrTestAmp').addEventListener('click', () => loadReagentTest('amp'));
  $('qcrSheets').addEventListener('click', (e) => {
    const addId = e.target.closest('[data-add]')?.dataset.add;
    if (addId) { emptyForced.delete(addId); sheets.get(addId)?.insertRow(); if (mode === 'simple') renderSimple(REAGENT_SHEETS.find((s) => s.id === addId)); return; }
    const clearId = e.target.closest('[data-clear]')?.dataset.clear;
    if (clearId) { if (confirm('이 표의 내용을 모두 지울까요? 되돌릴 수 없어요.')) clearSheet(REAGENT_SHEETS.find((s) => s.id === clearId)); return; }
    const del = e.target.closest('[data-delrow]');
    if (del) {
      const spec = REAGENT_SHEETS.find((s) => s.id === del.dataset.delrow);
      sheets.get(spec.id)?.deleteRow(+del.dataset.ri);
      renderSimple(spec);
    }
  });
  $('qcrSheets').addEventListener('change', cellChanged);

  const criteriaDetail = wireCriteriaDetail($, 'qcrPlan');

  function collectData() {
    const d = {
      author: $('qcrAuthor').value.trim(),
      date: $('qcrDate').value,
      timing: $('qcrPlanTiming').value.trim(),
      method: $('qcrPlanMethod').value,
      materialType: $('qcrPlanMaterialType').value,
      criteria: $('qcrPlanCriteria').value,
      qualPosRate: $('qcrPlanQualPosRate').value,
      qualNegRate: $('qcrPlanQualNegRate').value,
      quantMethod: $('qcrPlanQuantMethod').value,
      quantCv: $('qcrPlanQuantCv').value,
      quantSd: $('qcrPlanQuantSd').value,
      quantConfidence: $('qcrPlanQuantConfidence').value,
      quantAlpha: $('qcrPlanQuantAlpha').value,
    };
    REAGENT_SHEETS.forEach((s) => { d[s.id] = sheets.get(s.id)?.getData() ?? []; });
    return d;
  }
  async function applyData(data) {
    $('qcrAuthor').value = data.author || '';
    $('qcrDate').value = data.date || todayStr();
    $('qcrDatePick').value = DATE_RE.test($('qcrDate').value) ? $('qcrDate').value : todayStr();
    $('qcrPlanTiming').value = data.timing || '';
    $('qcrPlanMethod').value = data.method || '';
    $('qcrPlanMaterialType').value = data.materialType || '';
    $('qcrPlanCriteria').value = data.criteria || '';
    $('qcrPlanQualPosRate').value = data.qualPosRate ?? '100';
    $('qcrPlanQualNegRate').value = data.qualNegRate ?? '100';
    $('qcrPlanQuantMethod').value = data.quantMethod || '';
    $('qcrPlanQuantCv').value = data.quantCv ?? '5';
    $('qcrPlanQuantSd').value = data.quantSd ?? '2';
    $('qcrPlanQuantConfidence').value = data.quantConfidence || '95';
    $('qcrPlanQuantAlpha').value = data.quantAlpha ?? '0.05';
    criteriaDetail.refresh();
    REAGENT_SHEETS.forEach((s) => {
      const rows = data[s.id] ?? [];
      sheets.get(s.id)?.setData(padded(s, rows));
      if (mode === 'simple') renderSimple(s);
    });
  }
  function name() { return safeName(`내부정도관리_시약_${($('qcrDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildReagentModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_세부계획서.hwpx`);
  }

  wireStore($, 'reagent-plan', 'qcr_plan', { collectData, applyData });

  return { report, exportHwpx, name, collectData };
}

// ---------- 인력(계획): 인원수만 — 개인정보라 이름은 받지 않고 수기 작성 ----------
function initPersonnelPlan({ $, saveBlob }) {
  wireDateField($, 'qcpDate', 'qcpDatePick');
  const CNT_IDS = { existingMain: 'qcpExMainCnt', existingSub: 'qcpExSubCnt', newMain: 'qcpNewMainCnt', newSub: 'qcpNewSubCnt' };
  const clamp = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(0, Math.min(99, n)) : 0; };
  const criteriaDetail = wireCriteriaDetail($, 'qcpPlan');

  function collectData() {
    return {
      author: $('qcpAuthor').value.trim(),
      date: $('qcpDate').value,
      timing: $('qcpPlanTiming').value,
      method: $('qcpPlanMethod').value,
      criteria: $('qcpPlanCriteria').value,
      qualPosRate: $('qcpPlanQualPosRate').value,
      qualNegRate: $('qcpPlanQualNegRate').value,
      quantMethod: $('qcpPlanQuantMethod').value,
      quantCv: $('qcpPlanQuantCv').value,
      quantSd: $('qcpPlanQuantSd').value,
      quantConfidence: $('qcpPlanQuantConfidence').value,
      quantAlpha: $('qcpPlanQuantAlpha').value,
      material: $('qcpPlanMaterial').value.trim(),
      existingMain: clamp($(CNT_IDS.existingMain).value),
      existingSub: clamp($(CNT_IDS.existingSub).value),
      newMain: clamp($(CNT_IDS.newMain).value),
      newSub: clamp($(CNT_IDS.newSub).value),
    };
  }
  async function applyData(data) {
    $('qcpAuthor').value = data.author || '';
    $('qcpDate').value = data.date || todayStr();
    $('qcpDatePick').value = DATE_RE.test($('qcpDate').value) ? $('qcpDate').value : todayStr();
    $('qcpPlanTiming').value = data.timing || '';
    $('qcpPlanMethod').value = data.method || '';
    $('qcpPlanCriteria').value = data.criteria || '';
    $('qcpPlanQualPosRate').value = data.qualPosRate ?? '100';
    $('qcpPlanQualNegRate').value = data.qualNegRate ?? '100';
    $('qcpPlanQuantMethod').value = data.quantMethod || '';
    $('qcpPlanQuantCv').value = data.quantCv ?? '5';
    $('qcpPlanQuantSd').value = data.quantSd ?? '2';
    $('qcpPlanQuantConfidence').value = data.quantConfidence || '95';
    $('qcpPlanQuantAlpha').value = data.quantAlpha ?? '0.05';
    criteriaDetail.refresh();
    $('qcpPlanMaterial').value = data.material || '';
    $(CNT_IDS.existingMain).value = String(data.existingMain ?? 0);
    $(CNT_IDS.existingSub).value = String(data.existingSub ?? 0);
    $(CNT_IDS.newMain).value = String(data.newMain ?? 0);
    $(CNT_IDS.newSub).value = String(data.newSub ?? 0);
  }
  function name() { return safeName(`내부정도관리_인력_${($('qcpDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildPersonnelModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_세부계획서.hwpx`);
  }
  wireStore($, 'personnel-plan', 'qcp_plan', { collectData, applyData });
  return { report, exportHwpx, name, collectData };
}

// ---------- 장비(계획): 기존장비/신규장비 장비명 목록 ----------
function initEquipmentPlan({ $, saveBlob }) {
  wireDateField($, 'qceDate', 'qceDatePick');
  const lists = { existing: [''], new: [''] };

  function render(key, hostId) {
    $(hostId).innerHTML = lists[key].map((v, i) => `
      <div class="row" style="margin-bottom:6px">
        <label style="flex:1">장비명<input class="txt" data-eq="${key}" data-ei="${i}" value="${esc(v)}" placeholder="장비명"></label>
        <button type="button" class="linkbtn" data-eqdel="${key}" data-ei="${i}" style="align-self:flex-end">✕ 삭제</button>
      </div>`).join('');
  }
  render('existing', 'qceExistingList');
  render('new', 'qceNewList');

  function wireList(key, hostId) {
    $(hostId).addEventListener('input', (e) => {
      const input = e.target.closest(`[data-eq="${key}"]`);
      if (input) lists[key][+input.dataset.ei] = input.value;
    });
    $(hostId).addEventListener('click', (e) => {
      const del = e.target.closest(`[data-eqdel="${key}"]`);
      if (!del) return;
      lists[key].splice(+del.dataset.ei, 1);
      if (!lists[key].length) lists[key].push('');
      render(key, hostId);
    });
  }
  wireList('existing', 'qceExistingList');
  wireList('new', 'qceNewList');
  $('qceExistingAdd').addEventListener('click', () => { lists.existing.push(''); render('existing', 'qceExistingList'); });
  $('qceNewAdd').addEventListener('click', () => { lists.new.push(''); render('new', 'qceNewList'); });

  const criteriaDetail = wireCriteriaDetail($, 'qcePlan');

  function collectData() {
    return {
      author: $('qceAuthor').value.trim(),
      date: $('qceDate').value,
      timing: $('qcePlanTiming').value,
      method: $('qcePlanMethod').value,
      criteria: $('qcePlanCriteria').value,
      qualPosRate: $('qcePlanQualPosRate').value,
      qualNegRate: $('qcePlanQualNegRate').value,
      quantMethod: $('qcePlanQuantMethod').value,
      quantCv: $('qcePlanQuantCv').value,
      quantSd: $('qcePlanQuantSd').value,
      quantConfidence: $('qcePlanQuantConfidence').value,
      quantAlpha: $('qcePlanQuantAlpha').value,
      material: $('qcePlanMaterial').value.trim(),
      existing: lists.existing.slice(),
      new: lists.new.slice(),
    };
  }
  async function applyData(data) {
    $('qceAuthor').value = data.author || '';
    $('qceDate').value = data.date || todayStr();
    $('qceDatePick').value = DATE_RE.test($('qceDate').value) ? $('qceDate').value : todayStr();
    $('qcePlanTiming').value = data.timing || '';
    $('qcePlanMethod').value = data.method || '';
    $('qcePlanCriteria').value = data.criteria || '';
    $('qcePlanQualPosRate').value = data.qualPosRate ?? '100';
    $('qcePlanQualNegRate').value = data.qualNegRate ?? '100';
    $('qcePlanQuantMethod').value = data.quantMethod || '';
    $('qcePlanQuantCv').value = data.quantCv ?? '5';
    $('qcePlanQuantSd').value = data.quantSd ?? '2';
    $('qcePlanQuantConfidence').value = data.quantConfidence || '95';
    $('qcePlanQuantAlpha').value = data.quantAlpha ?? '0.05';
    criteriaDetail.refresh();
    $('qcePlanMaterial').value = data.material || '';
    lists.existing = (data.existing?.length ? data.existing.slice() : ['']);
    lists.new = (data.new?.length ? data.new.slice() : ['']);
    render('existing', 'qceExistingList');
    render('new', 'qceNewList');
  }
  function name() { return safeName(`내부정도관리_장비_${($('qceDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildEquipmentModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_세부계획서.hwpx`);
  }
  wireStore($, 'equipment-plan', 'qce_plan', { collectData, applyData });
  return { report, exportHwpx, name, collectData };
}

// 평가결과에서 저장해 둔 세부계획(임시저장 + 영구저장)을 골라 내용을 채워 준다 — 계획과 평가가 따로 놀지 않게.
async function planOptions(planKind) {
  let local = [];
  try { const a = JSON.parse(localStorage.getItem(`qc.${planKind}.drafts.v1`) || '[]'); local = (Array.isArray(a) ? a : []).map((r) => ({ key: `draft:${r.id}`, data: r.data, tag: '💾', who: '' })); } catch { /* 무시 */ }
  let shared = [];
  if (qcCloudAvailable()) {
    try { shared = (await pullShared(planKind)).map((r) => ({ key: `shared:${r.id}`, data: r.data, tag: '🌐', who: r.ownerName ? ` · ${r.ownerName}` : '' })); } catch { /* 네트워크 실패 등은 무시 */ }
  }
  return [...local, ...shared];
}

// 웰 하나가 어떤 신규/기존 인력·시약·장비로 처리됐는지 지정하는 선택지(평가결과 eds 탭마다 다름)
const WELL_TAG_OPTIONS = {
  reagent: [
    ['', '미지정'], ['ext-new', '추출시약·신규'], ['ext-old', '추출시약·기존'],
    ['amp-new', '증폭시약·신규'], ['amp-old', '증폭시약·기존'],
  ],
  personnel: [['', '미지정'], ['new', '신규인력'], ['old', '기존인력']],
  equipment: [['', '미지정'], ['new', '신규장비'], ['old', '기존장비']],
};

// ---------- 평가결과(공통): 계획서(HWPX) 첨부 + .eds 업로드 + 웰별 신규/기존 지정 + 의견·판정 ----------
function initEval({ $, saveBlob }, topic, prefix, kind, { withEds = false } = {}) {
  wireDateField($, `${prefix}_date`, `${prefix}_datePick`);
  const topicKey = topic === '시약' ? 'reagent' : topic === '인력' ? 'personnel' : 'equipment';
  let planFileName = '', edsFileName = '', edsSummary = null, edsWells = [], wellTags = {};
  let plateSel = new Set(), dragging = false, dragAdd = true, plateWired = false;
  const TAG_COLORS = { 'ext-old': '#6b8fc7', 'ext-new': '#2f6fe0', 'amp-old': '#d19a52', 'amp-new': '#e0792f', old: '#6b8fc7', new: '#2f6fe0' };
  const wellRowCol = (w) => { const m = /^([A-Za-z]+)(\d+)$/.exec(w || ''); return m ? { row: m[1].toUpperCase(), col: parseInt(m[2], 10) } : null; };

  function updateFileMsg() {
    const parts = [];
    parts.push(planFileName ? `📄 계획서: ${planFileName}` : '📄 계획서 첨부 안 됨');
    if (withEds) parts.push(edsFileName ? `🧫 eds: ${edsFileName}` : '🧫 eds 첨부 안 됨');
    $(`${prefix}_fileMsg`).textContent = parts.join(' · ');
  }
  updateFileMsg();

  $(`${prefix}_planFile`).addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file) return;
    planFileName = file.name; updateFileMsg();
  });

  function renderEdsTable() {
    const host = $(`${prefix}_edsTable`); if (!host) return;
    if (!edsSummary || !edsSummary.length) { host.innerHTML = ''; return; }
    host.innerHTML = `<table class="drt"><thead><tr><th>시료</th><th>표적</th><th>반복</th><th>양성</th><th>Ct 평균</th></tr></thead><tbody>${
      edsSummary.map((r) => `<tr><td>${esc(r.sample)}</td><td>${esc(r.target)}</td><td>${r.n}</td><td>${r.pos}</td><td>${r.mean != null ? r.mean.toFixed(2) : '–'}</td></tr>`).join('')
    }</tbody></table>`;
  }

  function renderWellTags() {
    const host = $(`${prefix}_wellTags`); if (!host) return;
    if (!edsWells.length) { host.innerHTML = ''; return; }
    const opts = WELL_TAG_OPTIONS[topicKey];
    const tagOpts = opts.filter(([v]) => v);
    const plateable = edsWells.map((w) => ({ ...w, rc: wellRowCol(w.well) })).filter((w) => w.rc);
    plateSel = new Set([...plateSel].filter((w) => plateable.some((p) => p.well === w)));
    let plateHtml = '';
    if (plateable.length) {
      const rows = [...new Set(plateable.map((w) => w.rc.row))].sort();
      const cols = [...new Set(plateable.map((w) => w.rc.col))].sort((a, b) => a - b);
      const byWell = new Map(plateable.map((w) => [w.well, w]));
      plateHtml = `<p class="note">아래 플레이트에서 웰을 눌러서 끌면 여러 개를 한 번에 고를 수 있어요(7500FAST 웰 선택과 같은 방식). 구분을 고르고 "적용"을 누르면 선택한 웰에 한 번에 지정돼요. 낱개로 바꾸려면 아래 표의 드롭다운을 써도 돼요.</p>
        <div class="qcplate-toolbar">
          <select id="${prefix}_plateTag" class="txt" style="flex:0 0 auto">${tagOpts.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('')}</select>
          <button id="${prefix}_plateApply" type="button">✅ 선택한 웰(<span id="${prefix}_plateCount">${plateSel.size}</span>)에 적용</button>
          <button id="${prefix}_plateClear" type="button" class="linkbtn">선택 해제</button>
        </div>
        <table class="qcplate"><thead><tr><th></th>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${
          rows.map((rl) => `<tr><th>${esc(rl)}</th>${cols.map((c) => {
            const well = `${rl}${c}`; const w = byWell.get(well);
            if (!w) return '<td class="e"></td>';
            const tag = wellTags[well];
            return `<td class="pw${plateSel.has(well) ? ' sel' : ''}${tag ? ' tagged' : ''}" data-well="${esc(well)}" style="${tag ? `--bg:${TAG_COLORS[tag] || '#9aa5ab'}` : ''}" title="${esc(well)} · ${esc(w.sample)}${tag ? ' · ' + esc(tagLabel[tag] || tag) : ''}">${esc(well)}</td>`;
          }).join('')}</tr>`).join('')
        }</tbody></table>`;
    }
    host.innerHTML = `<p class="note">이 eds의 각 웰이 어떤 ${topic === '시약' ? '시약' : topic === '인력' ? '인력' : '장비'}으로 처리됐는지 지정해 주세요(신규/기존 비교에 쓰여요).</p>` + plateHtml +
      `<table class="drt"><thead><tr><th>웰</th><th>시료</th><th>구분</th></tr></thead><tbody>${
        edsWells.map((w) => `<tr><td>${esc(w.well)}</td><td>${esc(w.sample)}</td><td><select class="txt wtag" data-well="${esc(w.well)}">${
          opts.map(([v, label]) => `<option value="${esc(v)}" ${wellTags[w.well] === v ? 'selected' : ''}>${esc(label)}</option>`).join('')
        }</select></td></tr>`).join('')
      }</tbody></table>`;
    host.querySelectorAll('.wtag').forEach((sel) => sel.addEventListener('change', () => {
      const v = sel.value; const well = sel.dataset.well;
      if (v) wellTags[well] = v; else delete wellTags[well];
      renderStats(); renderWellTags();
    }));
    if (plateable.length) wirePlateEvents(host);
  }

  function wirePlateEvents(host) {
    if (plateWired) return; plateWired = true;
    const findTd = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest ? el.closest('td.pw') : null; };
    const toggle = (td) => {
      const well = td.dataset.well;
      if (dragAdd) plateSel.add(well); else plateSel.delete(well);
      td.classList.toggle('sel', dragAdd);
      const el = $(`${prefix}_plateCount`); if (el) el.textContent = plateSel.size;
    };
    host.addEventListener('mousedown', (e) => {
      const td = e.target.closest('td.pw'); if (!td) return;
      e.preventDefault(); dragging = true; dragAdd = !plateSel.has(td.dataset.well); toggle(td);
    });
    host.addEventListener('mouseover', (e) => {
      if (!dragging) return; const td = e.target.closest('td.pw'); if (!td) return; toggle(td);
    });
    host.addEventListener('touchstart', (e) => {
      const td = e.target.closest('td.pw'); if (!td) return;
      e.preventDefault(); dragging = true; dragAdd = !plateSel.has(td.dataset.well); toggle(td);
    }, { passive: false });
    host.addEventListener('touchmove', (e) => {
      if (!dragging) return; e.preventDefault();
      const t = e.touches[0]; const td = findTd(t.clientX, t.clientY); if (!td) return; toggle(td);
    }, { passive: false });
    host.addEventListener('click', (e) => {
      if (e.target.id === `${prefix}_plateApply`) {
        const tag = $(`${prefix}_plateTag`).value;
        if (!tag || !plateSel.size) return;
        plateSel.forEach((well) => { wellTags[well] = tag; });
        renderStats(); renderWellTags();
      } else if (e.target.id === `${prefix}_plateClear`) {
        plateSel.clear(); renderWellTags();
      }
    });
    window.addEventListener('mouseup', () => { dragging = false; });
    window.addEventListener('touchend', () => { dragging = false; });
  }

  const tagLabel = Object.fromEntries(WELL_TAG_OPTIONS[topicKey].filter(([v]) => v).map(([v, label]) => [v, label]));
  function forceMethod() {
    if (topicKey !== 'reagent') return undefined;
    const criteria = $(`${prefix}_criteria`)?.value;
    if (criteria !== '정량평가' && criteria !== '정성+정량평가') return undefined;
    const q = $(`${prefix}_quantMethod`)?.value;
    return q ? q.toLowerCase() : undefined;
  }
  function renderStats() {
    const host = $(`${prefix}_stats`); if (!host) return;
    const cvThreshold = parseFloat($(`${prefix}_cvThreshold`).value) || 5;
    const comparisons = compareGroups(edsWells, wellTags, tagLabel, cvThreshold, forceMethod());
    if (!comparisons.length) { host.innerHTML = ''; return; }
    host.innerHTML = `<table class="drt"><thead><tr><th>표적</th><th>방법</th><th>구분</th><th>웰 수</th><th>Ct 평균</th><th>CV%</th><th>판정</th></tr></thead><tbody>${
      comparisons.flatMap((c) => c.groups.map((g, i) => `<tr><td>${i === 0 ? esc(c.target) : ''}</td><td>${i === 0 ? esc(c.method) : ''}</td><td>${esc(g.label)}</td><td>${g.n}</td><td>${g.mean.toFixed(2)}</td><td>${g.cv.toFixed(2)}</td><td>${i === 0 ? (c.pass ? '✅ 적합' : '⚠️ 부적합') : ''}</td></tr>`)).join('')
    }</tbody></table><p class="note">${comparisons.map((c) => esc(`· ${c.target}: ${c.detail}`)).join('<br>')}</p>`;
  }

  // 시약 평가결과만: 평가기준(정성/정량/정성+정량)에 따라 일치성 입력칸·정량평가 방법 선택칸을 보여 준다.
  function refreshCriteria() {
    const criteria = $(`${prefix}_criteria`)?.value;
    if (criteria === undefined) return;
    $(`${prefix}_qualBlock`).hidden = criteria !== '정성평가' && criteria !== '정성+정량평가';
    $(`${prefix}_quantBlock`).hidden = criteria !== '정량평가' && criteria !== '정성+정량평가';
    renderStats();
  }
  if (topicKey === 'reagent' && $(`${prefix}_criteria`)) {
    $(`${prefix}_criteria`).addEventListener('change', refreshCriteria);
    $(`${prefix}_quantMethod`).addEventListener('change', renderStats);
    refreshCriteria();
  }

  // 시약 평가결과만: "샘플 평가결과 채우기" — 추출시약 비교(기존 2웰·신규 2웰) 예시를 모든 칸에 채워 넣어
  // 웰 선택·판정까지 전체 흐름을 한 번에 보여 준다(가상 데이터, 실제 eds 파일 없이 동작).
  if (topicKey === 'reagent' && $(`${prefix}_sample`)) {
    $(`${prefix}_sample`).addEventListener('click', () => {
      $(`${prefix}_author`).value = '김검사';
      $(`${prefix}_date`).value = todayStr();
      $(`${prefix}_datePick`).value = todayStr();
      $(`${prefix}_institution`).value = 'OO보건환경연구원';
      $(`${prefix}_manager`).value = '이담당 (000-000-0000)';
      $(`${prefix}_evaluator`).value = '박평가관';
      $(`${prefix}_timing`).value = '2026-12 정기평가';
      $(`${prefix}_method`).value = '핵산추출시약 및 장비 변경평가';
      $(`${prefix}_extEquip`).value = 'Manual';
      $(`${prefix}_extReagent`).value = 'QIAamp Viral RNA Mini kit → NucleoMag 96 Virus kit';
      $(`${prefix}_ampEquip`).value = 'AB 7500 Fast';
      $(`${prefix}_ampReagent`).value = '(코젠) PowerChek SARS-CoV-2 Real-time PCR kit';
      $(`${prefix}_ampCondition`).value = 'RT 50℃ 15m 1Cycle / D 95℃ 3m 1Cycle / pAmp 95℃ 5s·60℃ 40s 5Cycle / Amp 95℃ 5s·60℃ 40s 40Cycle';
      $(`${prefix}_extRepeat`).value = '2';
      $(`${prefix}_ampRepeat`).value = '';
      $(`${prefix}_materialType`).value = '표준물질(Reference Material)';
      $(`${prefix}_posCount`).value = '4';
      $(`${prefix}_negCount`).value = '2';
      $(`${prefix}_criteria`).value = '정성+정량평가';
      $(`${prefix}_posMatch`).value = '4';
      $(`${prefix}_posTotal`).value = '4';
      $(`${prefix}_negMatch`).value = '2';
      $(`${prefix}_negTotal`).value = '2';
      $(`${prefix}_quantMethod`).value = 'CV';
      refreshCriteria();
      edsFileName = '샘플_추출시약비교.eds(가상 데이터)';
      edsSummary = [
        { sample: 'S1', target: 'GENE_A', n: 4, pos: 4, mean: 20.5 },
        { sample: 'S1', target: 'IC', n: 4, pos: 4, mean: 25.15 },
      ];
      edsWells = [
        { well: 'A1', sample: 'S1', targets: { GENE_A: { ct: 20.1, detected: true }, IC: { ct: 25.0, detected: true } } },
        { well: 'A2', sample: 'S1', targets: { GENE_A: { ct: 20.4, detected: true }, IC: { ct: 25.2, detected: true } } },
        { well: 'A3', sample: 'S1', targets: { GENE_A: { ct: 20.6, detected: true }, IC: { ct: 25.1, detected: true } } },
        { well: 'A4', sample: 'S1', targets: { GENE_A: { ct: 20.9, detected: true }, IC: { ct: 25.3, detected: true } } },
      ];
      wellTags = { A1: 'ext-old', A2: 'ext-old', A3: 'ext-new', A4: 'ext-new' };
      $(`${prefix}_opinion`).value = '추출시약(QIAamp Viral RNA Mini kit → NucleoMag 96 Virus kit) 변경 전후 Ct 값 차이가 허용범위(CV% ≤5%) 이내로 확인되어 적합으로 판정함. (샘플 데이터)';
      $(`${prefix}_verdict`).value = '적합';
      renderEdsTable(); renderWellTags(); renderStats(); updateFileMsg();
    });
  }

  if (withEds) {
    $(`${prefix}_edsFile`).addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try {
        if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패');
        const data = await readEds(await file.arrayBuffer(), JSZip);
        edsFileName = file.name; edsSummary = summarize(data);
        const byWell = new Map();
        for (const r of data.reads) {
          const w = byWell.get(r.well) ?? { well: r.well, sample: r.sample, targets: {} };
          w.targets[r.target] = { ct: r.ct, detected: r.detected };
          byWell.set(r.well, w);
        }
        edsWells = [...byWell.values()];
        wellTags = {};
        renderEdsTable(); renderWellTags(); renderStats(); updateFileMsg();
      } catch (err) { $(`${prefix}_fileMsg`).textContent = 'eds 읽기 실패: ' + err.message; }
    });
    $(`${prefix}_cvThreshold`).addEventListener('input', renderStats);
  }

  // ---- 세부계획서 불러오기: 고르면 그 계획의 작성자·평가시점·방법·물질·기준 등을 채운다(평가결과에서 직접 고친 값은 그대로 덮어쓰니 고르기 전에 입력하세요) ----
  const planSel = $(`${prefix}_planLink`);
  let planOpts = [];
  async function refreshPlanOptions(keepKey) {
    if (!planSel) return;
    planOpts = await planOptions(`${topicKey}-plan`);
    planSel.innerHTML = '<option value="">선택 안 함</option>' + planOpts.map((o) =>
      `<option value="${esc(o.key)}">${o.tag} ${esc(o.data.author || '(이름 없음)')} · ${esc(o.data.date || '–')} · ${esc(o.data.method || '방법 미입력')}${esc(o.who)}</option>`).join('');
    planSel.value = planOpts.some((o) => o.key === keepKey) ? keepKey : '';
  }
  const setVal = (id, v) => { const el = $(id); if (el && v !== undefined && v !== null) el.value = v; };
  function applyPlan(d) {
    setVal(`${prefix}_author`, d.author || '');
    setVal(`${prefix}_timing`, d.timing || '');
    setVal(`${prefix}_method`, d.method || '');
    if (topicKey === 'reagent') {
      setVal(`${prefix}_materialType`, d.materialType || '');
      setVal(`${prefix}_criteria`, d.criteria || '');
      if (['CV', 'SD', 'ttest', 'ANOVA'].includes(d.quantMethod)) setVal(`${prefix}_quantMethod`, d.quantMethod);
      const first = (rows) => (rows || []).map((r) => String(r?.[0] ?? '').trim()).filter(Boolean)[0] || '';
      const pair = (o, n) => (o && n ? `${o} → ${n}` : (n || o));
      setVal(`${prefix}_extReagent`, pair(first(d.qcrExtOld), first(d.qcrExtNew)));
      setVal(`${prefix}_ampReagent`, pair(first(d.qcrAmpOld), first(d.qcrAmpNew)));
      refreshCriteria();
    } else {
      setVal(`${prefix}_material`, d.material || '');
    }
    planFileName = `세부계획서(${d.author || '–'} · ${d.date || '–'})`; updateFileMsg();
    renderStats();
  }
  if (planSel) {
    refreshPlanOptions('');
    planSel.addEventListener('focus', () => refreshPlanOptions(planSel.value)); // 방금 저장한 계획도 바로 목록에 나오게
    planSel.addEventListener('change', () => {
      const o = planOpts.find((x) => x.key === planSel.value);
      if (o) applyPlan(o.data);
    });
  }

  function collectData() {
    const d = {
      author: $(`${prefix}_author`).value.trim(),
      date: $(`${prefix}_date`).value,
      institution: $(`${prefix}_institution`).value.trim(),
      manager: $(`${prefix}_manager`).value.trim(),
      evaluator: $(`${prefix}_evaluator`).value.trim(),
      timing: $(`${prefix}_timing`).value,
      method: $(`${prefix}_method`).value,
      extEquip: $(`${prefix}_extEquip`).value.trim(),
      extReagent: $(`${prefix}_extReagent`).value.trim(),
      ampEquip: $(`${prefix}_ampEquip`).value.trim(),
      ampReagent: $(`${prefix}_ampReagent`).value.trim(),
      ampCondition: $(`${prefix}_ampCondition`).value.trim(),
      planFileName, opinion: $(`${prefix}_opinion`).value.trim(), verdict: $(`${prefix}_verdict`).value,
    };
    if (topicKey === 'personnel') {
      d.disease = $(`${prefix}_disease`).value.trim();
    }
    if (topicKey === 'reagent') {
      d.extRepeat = $(`${prefix}_extRepeat`).value;
      d.ampRepeat = $(`${prefix}_ampRepeat`).value;
      d.materialType = $(`${prefix}_materialType`).value;
      d.posCount = $(`${prefix}_posCount`).value;
      d.negCount = $(`${prefix}_negCount`).value;
      d.criteria = $(`${prefix}_criteria`).value;
      d.posMatch = $(`${prefix}_posMatch`).value;
      d.posTotal = $(`${prefix}_posTotal`).value;
      d.negMatch = $(`${prefix}_negMatch`).value;
      d.negTotal = $(`${prefix}_negTotal`).value;
      d.quantMethod = $(`${prefix}_quantMethod`).value;
    } else {
      d.material = $(`${prefix}_material`).value.trim();
    }
    if (withEds) { d.edsFileName = edsFileName; d.edsSummary = edsSummary; d.edsWells = edsWells; d.wellTags = wellTags; d.cvThreshold = parseFloat($(`${prefix}_cvThreshold`).value) || 5; }
    return d;
  }
  async function applyData(data) {
    $(`${prefix}_author`).value = data.author || '';
    $(`${prefix}_date`).value = data.date || todayStr();
    $(`${prefix}_datePick`).value = DATE_RE.test($(`${prefix}_date`).value) ? $(`${prefix}_date`).value : todayStr();
    $(`${prefix}_institution`).value = data.institution || '';
    $(`${prefix}_manager`).value = data.manager || '';
    $(`${prefix}_evaluator`).value = data.evaluator || '';
    $(`${prefix}_timing`).value = data.timing || '';
    $(`${prefix}_method`).value = data.method || '';
    $(`${prefix}_extEquip`).value = data.extEquip || '';
    $(`${prefix}_extReagent`).value = data.extReagent || '';
    $(`${prefix}_ampEquip`).value = data.ampEquip || '';
    $(`${prefix}_ampReagent`).value = data.ampReagent || '';
    $(`${prefix}_ampCondition`).value = data.ampCondition || '';
    if (topicKey === 'personnel') {
      $(`${prefix}_disease`).value = data.disease || '';
    }
    if (topicKey === 'reagent') {
      $(`${prefix}_extRepeat`).value = data.extRepeat ?? '';
      $(`${prefix}_ampRepeat`).value = data.ampRepeat ?? '';
      $(`${prefix}_materialType`).value = data.materialType || '';
      $(`${prefix}_posCount`).value = data.posCount ?? '';
      $(`${prefix}_negCount`).value = data.negCount ?? '';
      $(`${prefix}_criteria`).value = data.criteria || '';
      $(`${prefix}_posMatch`).value = data.posMatch ?? '';
      $(`${prefix}_posTotal`).value = data.posTotal ?? '';
      $(`${prefix}_negMatch`).value = data.negMatch ?? '';
      $(`${prefix}_negTotal`).value = data.negTotal ?? '';
      $(`${prefix}_quantMethod`).value = data.quantMethod || '';
      $(`${prefix}_qualBlock`).hidden = data.criteria !== '정성평가' && data.criteria !== '정성+정량평가';
      $(`${prefix}_quantBlock`).hidden = data.criteria !== '정량평가' && data.criteria !== '정성+정량평가';
    } else {
      $(`${prefix}_material`).value = data.material || '';
    }
    planFileName = data.planFileName || '';
    if (withEds) {
      edsFileName = data.edsFileName || ''; edsSummary = data.edsSummary || null;
      edsWells = data.edsWells || []; wellTags = data.wellTags || {};
      $(`${prefix}_cvThreshold`).value = String(data.cvThreshold ?? 5);
      renderEdsTable(); renderWellTags(); renderStats();
    }
    $(`${prefix}_opinion`).value = data.opinion || '';
    $(`${prefix}_verdict`).value = data.verdict || '';
    updateFileMsg();
  }
  function name() { return safeName(`내부정도관리_${topic}_${($(`${prefix}_date`).value || todayStr()).replaceAll('-', '')}`); }
  async function report() {
    const model = buildEvalModel(topicKey, collectData());
    return { model, pages: renderPages(model, {}) };
  }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_평가결과서.hwpx`);
  }
  wireStore($, kind, prefix, { collectData, applyData });
  return { report, exportHwpx, name, collectData };
}


// 입력칸 사이를 화살표 키로 옮겨 다닌다(↑↓: 이전/다음 칸, ←→: 글자 맨 앞·뒤에서 이전/다음 칸). 스프레드시트·목록 선택창 안에서는 원래 동작을 그대로 둔다.
function wireArrowNav(root) {
  const SEL = 'input:not([type=hidden]):not([type=file]):not([type=date]):not([type=checkbox]):not([type=radio]):not([disabled]), select:not([disabled]), textarea:not([disabled])';
  root.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const el = e.target;
    if (!el.matches || !el.matches(SEL) || el.closest('.jss_container, .jspreadsheet, .jss_content')) return;
    if (el.list) return; // 검색 목록(datalist)이 있는 칸은 목록 고르기에 위·아래를 씀
    if (el.tagName === 'SELECT') { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return; /* 위·아래는 고르기에 씀 */ if (!e.altKey) return; }
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight';
    if (el.tagName === 'TEXTAREA') {
      // 여러 줄 칸은 첫 줄/마지막 줄·글자 끝에서만 넘어간다
      const v = el.value, a = el.selectionStart, b = el.selectionEnd;
      if (a !== b) return;
      if (vertical && (fwd ? v.indexOf('\n', a) !== -1 : v.lastIndexOf('\n', a - 1) !== -1)) return;
      if (!vertical && (fwd ? a !== v.length : a !== 0)) return;
    } else if (!vertical && el.type !== 'number' && el.type !== 'date') {
      const a = el.selectionStart, b = el.selectionEnd;
      if (a == null || a !== b || (fwd ? a !== el.value.length : a !== 0)) return;
    }
    const all = [...root.querySelectorAll(SEL)].filter((x) => x.offsetParent !== null && !x.closest('.jss_container, .jspreadsheet'));
    const i = all.indexOf(el); if (i < 0) return;
    const next = all[i + (fwd ? 1 : -1)]; if (!next) return;
    e.preventDefault(); next.focus(); if (next.select && next.tagName !== 'SELECT') { try { next.select(); } catch { /* 무시 */ } }
  });
}

export function initQc({ $, saveBlob }) {
  const qcRoot = $('qcMasterSection')?.parentElement; if (qcRoot) wireArrowNav(qcRoot);
  const masterPlan = initMasterPlan({ $, saveBlob });
  const reagentPlan = initReagentPlan({ $, saveBlob });
  const personnelPlan = initPersonnelPlan({ $, saveBlob });
  const equipmentPlan = initEquipmentPlan({ $, saveBlob });
  const reagentEval = initEval({ $, saveBlob }, '시약', 'qcr_eval', 'reagent-eval', { withEds: true });
  const personnelEval = initEval({ $, saveBlob }, '인력', 'qcp_eval', 'personnel-eval', { withEds: true });
  const equipmentEval = initEval({ $, saveBlob }, '장비', 'qce_eval', 'equipment-eval', { withEds: true });

  function setSub(next) {
    $('qcSubMaster').classList.toggle('on', next === 'master');
    $('qcSubReagent').classList.toggle('on', next === 'reagent');
    $('qcSubPersonnel').classList.toggle('on', next === 'personnel');
    $('qcSubEquipment').classList.toggle('on', next === 'equipment');
    $('qcMasterSection').hidden = next !== 'master';
    $('qcReagentSection').hidden = next !== 'reagent';
    $('qcPersonnelSection').hidden = next !== 'personnel';
    $('qcEquipmentSection').hidden = next !== 'equipment';
  }
  $('qcSubMaster').addEventListener('click', () => setSub('master'));
  $('qcSubReagent').addEventListener('click', () => setSub('reagent'));
  $('qcSubPersonnel').addEventListener('click', () => setSub('personnel'));
  $('qcSubEquipment').addEventListener('click', () => setSub('equipment'));
  setSub('reagent');

  function wirePhase(planBtn, evalBtn, planPanel, evalPanel) {
    const set = (phase) => {
      $(planBtn).classList.toggle('on', phase === 'plan');
      $(evalBtn).classList.toggle('on', phase === 'eval');
      $(planPanel).hidden = phase !== 'plan';
      $(evalPanel).hidden = phase !== 'eval';
    };
    $(planBtn).addEventListener('click', () => set('plan'));
    $(evalBtn).addEventListener('click', () => set('eval'));
  }
  wirePhase('qcrPhasePlan', 'qcrPhaseEval', 'qcrPlanPanel', 'qcrEvalPanel');
  wirePhase('qcpPhasePlan', 'qcpPhaseEval', 'qcpPlanPanel', 'qcpEvalPanel');
  wirePhase('qcePhasePlan', 'qcePhaseEval', 'qcePlanPanel', 'qceEvalPanel');

  // 시약 계획을 저장(임시/영구)할 때 입력된 시약명을 자동완성 목록에도 같이 남긴다(추출/증폭 구분 유지)
  function noteNames() {
    if (!qcCloudAvailable()) return;
    const d = reagentPlan.collectData();
    REAGENT_SHEETS.forEach((s) => {
      (d[s.id] || []).forEach((row) => { const n = row?.[0]; if (n && n.trim()) noteReagentName(n.trim(), s.kind); });
    });
  }
  $('qcr_plan_saveDraft').addEventListener('click', noteNames);
  $('qcr_plan_saveShared').addEventListener('click', noteNames);

  return {
    master: masterPlan,
    reagent: reagentPlan, personnel: personnelPlan, equipment: equipmentPlan,
    reagentEval, personnelEval, equipmentEval,
  };
}
