// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// LabLoger 탭: 진단검사 기록(검체 접수 → 전처리 → 핵산추출 → 유전자증폭)을 입력한다.
// 간편 입력(줄마다 라벨 있는 칸)과 스프레드시트(Jspreadsheet CE) 두 가지 보기를 토글하고, 값은 항상 같이 움직인다(표준곡선 Ct 입력과 같은 방식).
// 목록에 저장하면(localStorage, 이 브라우저에만) 나중에 눌러서 이어 입력할 수 있다 — 서버에는 저장하지 않는다.
import { recognizeText } from './ocr-lite.js';
import { buildModel, renderPages, buildHwpx } from './logger-report.js';
import { available as cloudAvailable, pushRecord as cloudPush, deleteRecordRemote as cloudDelete, pullRecords as cloudPull } from './logger-cloud.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- 목록 저장(이 브라우저에만, localStorage) ----------
const STORE_KEY = 'labloger.records.v1';

function loadRecords() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveRecords(arr) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(arr)); } catch { /* 저장 공간 부족 등은 무시 */ }
}
function newId() {
  return (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const SHEETS = [
  {
    id: 'logRecv', num: 1, title: '검체 접수', example: '예) P0001, 26-HP-EV-002, 전혈, 적',
    columns: [
      { title: '검사의뢰번호', width: 120 },
      { title: '기관검체고유번호', width: 150 },
      { title: '검체종류', width: 100 },
      { title: '적/부', width: 70, type: 'dropdown', source: ['적', '부'] },
    ],
    sample: [['P0001', '26-HP-EV-002', '전혈', '적'], ['P0002', '26-HP-EV-003', '전혈', '적'], ['P0003', '26-HP-EV-004', '비인두도말', '부']],
  },
  {
    id: 'logPre', num: 2, title: '검체 전처리', example: '예) 26-HP-EV-002, 140(숫자만 입력하면 140μL(λ)로 표시돼요), 26-HP-EV-002-01~05, 5EA',
    columns: [
      { title: '기관검체고유번호', width: 150 },
      { title: '전처리사용량', width: 150 },
      { title: '잔여검체 고유번호', width: 170 },
      { title: '수량', width: 80 },
    ],
    sample: [['26-HP-EV-002', '140', '26-HP-EV-002-01~05', '5EA'], ['26-HP-EV-003', '140', '26-HP-EV-003-01~05', '5EA'], ['26-HP-EV-004', '140', '26-HP-EV-004-01~03', '3EA']],
  },
  {
    id: 'logExt', num: 3, title: '핵산추출방법', example: '추출방법을 "메뉴얼"로 하면 추출장비 칸은 잠겨요(자동 추출기를 안 쓰므로)',
    columns: [
      { title: '추출방법', width: 100, type: 'dropdown', source: ['자동', '메뉴얼'] },
      { title: '추출장비', width: 130 },
      { title: '추출시약', width: 170, combo: ['Promega (프로메가)', 'Qiagen (퀴아젠)', 'Thermo Fisher (써모)'] },
      { title: '추출시약 lot/Ex date', width: 170 },
    ],
    sample: [['자동', 'MagNA Pure 96 (가상 예시)', 'Qiagen (퀴아젠)', 'LOT2026A / 2027-06-30']],
  },
  {
    id: 'logAmp', num: 4, title: '유전자증폭', example: '',
    columns: [
      { title: '증폭시약', width: 110 },
      { title: '증폭시약 lot/Ex date', width: 170 },
      { title: '증폭장비', width: 140, combo: ['AB 7500 Fast', 'QuantStudio 5', 'CFX96'] },
      { title: '장비고유번호', width: 110 },
      { title: 'Raw data file 명', width: 150 },
    ],
    sample: [['RealStar Filovirus Screen RT-PCR Kit (가상 예시)', 'LOT2026B / 2027-03-31', 'AB 7500 Fast', 'PCR-0001', '20261201_run01.eds']],
  },
];

// 핵산추출방법 표에서 "추출방법"(0열)이 "메뉴얼"이면 같은 줄의 "추출장비"(1열)를 잠근다(자동 추출기를 쓰지 않으므로).
const EXT_METHOD_LOCK = { sheetId: 'logExt', methodCol: 0, equipCol: 1, lockValue: '메뉴얼' };
const colLetter = (i) => String.fromCharCode(65 + i);
// 검체 전처리 표에서 "전처리사용량"(1열)은 숫자만 입력받고, 보일 때는 항상 "숫자μL(λ)"로 표기한다.
const PRETREAT_UNIT = { sheetId: 'logPre', col: 1, unit: 'μL(λ)' };

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function initLogger({ $, saveBlob }) {
  const sheets = new Map(); // id -> jspreadsheet worksheet instance
  let mode = 'simple';
  // 모든 날짜는 YYYY-MM-DD로 통일한다. <input type=date>는 브라우저 로캘에 따라 화면 표시가 달라지므로(예: 12/01/2026)
  // 숨겨 둔 달력 선택 전용으로만 쓰고, 실제로 보이는 칸은 text(placeholder: YYYY-MM-DD)로 둔다.
  $('logDate').value = todayStr();
  $('logDatePick').value = todayStr();
  $('logDatePick').addEventListener('input', () => {
    if (DATE_RE.test($('logDatePick').value)) { $('logDate').value = $('logDatePick').value; $('logDate').classList.remove('bad'); }
  });
  $('logDate').addEventListener('blur', () => {
    const v = $('logDate').value.trim();
    $('logDate').classList.toggle('bad', v !== '' && !DATE_RE.test(v));
    if (DATE_RE.test(v)) $('logDatePick').value = v;
  });

  function padded(spec, rows, min = 1) {
    const base = rows.map((r) => r.slice(0, spec.columns.length));
    while (base.length < min) base.push(spec.columns.map(() => ''));
    return base;
  }

  // 핵산추출방법 표: 추출방법이 "메뉴얼"인 줄은 추출장비 칸을 잠근다(스프레드시트·간편 입력 모두).
  function applyExtractionLocks(spec) {
    if (spec.id !== EXT_METHOD_LOCK.sheetId) return;
    const ws = sheets.get(spec.id);
    if (!ws) return;
    ws.getData().forEach((row, ri) => {
      const locked = row[EXT_METHOD_LOCK.methodCol] === EXT_METHOD_LOCK.lockValue;
      if (locked && row[EXT_METHOD_LOCK.equipCol]) ws.setValueFromCoords(EXT_METHOD_LOCK.equipCol, ri, '', true); // 메뉴얼이면 추출장비는 공백으로
      ws.setReadOnly(`${colLetter(EXT_METHOD_LOCK.equipCol)}${ri + 1}`, locked);
    });
  }

  // 검체 전처리 표: 전처리사용량 칸은 숫자만 남기고 항상 "숫자μL(λ)"로 다시 써 준다.
  function applyUnitFormatting(spec) {
    if (spec.id !== PRETREAT_UNIT.sheetId) return;
    const ws = sheets.get(spec.id);
    if (!ws) return;
    ws.getData().forEach((row, ri) => {
      const raw = String(row[PRETREAT_UNIT.col] ?? '').trim();
      if (!raw) return;
      const num = raw.replace(/[^\d.]/g, '');
      const formatted = num ? `${num}${PRETREAT_UNIT.unit}` : '';
      if (raw !== formatted) ws.setValueFromCoords(PRETREAT_UNIT.col, ri, formatted, true);
    });
  }

  function applyAll(spec) { applyExtractionLocks(spec); applyUnitFormatting(spec); }

  function buildSheet(spec) {
    const host = document.getElementById(`${spec.id}_sheet`);
    if (typeof jspreadsheet === 'undefined') { host.innerHTML = '<p class="note">스프레드시트 라이브러리를 불러오지 못했어요. 새로고침해 주세요.</p>'; return; }
    // "combo" 칸(추출시약·증폭장비)은 Jspreadsheet의 dropdown이 자유 입력을 막는 검색창이라, 일반 텍스트 칸으로 둔다
    // (선택 목록은 간편 입력 쪽 datalist에서만 제공 — 그래도 값은 항상 같이 움직인다).
    const cols = spec.columns.map((c) => ({ type: c.type || 'text', title: c.title, width: c.width, ...(c.source && c.type === 'dropdown' ? { source: c.source } : {}) }));
    const r = jspreadsheet(host, {
      worksheets: [{
        data: padded(spec, []),
        columns: cols,
        minDimensions: [cols.length, 1],
        allowInsertRow: true, allowDeleteRow: true, allowInsertColumn: false, allowDeleteColumn: false,
        allowRenameColumn: false, allowComments: false, columnSorting: false, columnDrag: false, rowDrag: false, search: false, tableOverflow: false, wordWrap: false,
        onafterchanges: () => { applyAll(spec); if (mode === 'simple') renderSimple(spec); },
      }],
      toolbar: false,
    });
    sheets.set(spec.id, Array.isArray(r) ? r[0] : r.worksheets?.[0] ?? r);
    applyAll(spec);
    // Jspreadsheet CE의 onafterchanges는 (이 버전에서) 드롭다운 선택·직접 타이핑 모두 자동으로는 안 불려서
    // 셀 하나를 고치는 모든 조작(클릭으로 드롭다운 고르기, 타이핑 후 Enter/Tab/클릭으로 빠져나가기) 뒤에 직접 다시 적용한다.
    host.addEventListener('mouseup', () => setTimeout(() => { applyAll(spec); if (mode === 'simple') renderSimple(spec); }, 30));
    host.addEventListener('keyup', () => setTimeout(() => { applyAll(spec); if (mode === 'simple') renderSimple(spec); }, 30));
  }

  function clearSheet(spec) {
    sheets.get(spec.id)?.setData(padded(spec, []));
    applyAll(spec);
    if (mode === 'simple') renderSimple(spec);
  }

  function loadSample() {
    $('logAuthor').value = $('logAuthor').value.trim() || '김하수';
    SHEETS.forEach((s) => { sheets.get(s.id)?.setData(padded(s, s.sample)); applyAll(s); if (mode === 'simple') renderSimple(s); });
  }

  // ---------- 간편 입력(줄마다 라벨 있는 칸) ----------
  function renderSimple(spec) {
    const host = document.getElementById(`${spec.id}_simple`);
    const rows = sheets.get(spec.id)?.getData() ?? [];
    host.innerHTML = rows.map((row, ri) => {
      const locked = spec.id === EXT_METHOD_LOCK.sheetId && row[EXT_METHOD_LOCK.methodCol] === EXT_METHOD_LOCK.lockValue;
      return `
      <div class="simple-row">
        <div class="simple-row-head"><b>#${ri + 1}</b><button type="button" class="linkbtn" data-delrow="${spec.id}" data-ri="${ri}">✕ 삭제</button></div>
        <div class="row">${spec.columns.map((c, ci) => {
          const name = `${spec.id}__${ri}__${ci}`;
          const isLockedEquip = spec.id === EXT_METHOD_LOCK.sheetId && ci === EXT_METHOD_LOCK.equipCol && locked;
          const isUnitCol = spec.id === PRETREAT_UNIT.sheetId && ci === PRETREAT_UNIT.col;
          if (c.type === 'dropdown') return `<label>${esc(c.title)}<select data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}"><option value="">선택</option>${c.source.map((o) => `<option value="${esc(o)}" ${row[ci] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
          if (c.combo) {
            const dl = `dl_${spec.id}_${ci}`;
            return `<label>${esc(c.title)}<input class="txt" list="${dl}" data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}" placeholder="선택 또는 직접 입력"><datalist id="${dl}">${c.combo.map((o) => `<option value="${esc(o)}">`).join('')}</datalist></label>`;
          }
          if (isUnitCol) return `<label>${esc(c.title)}<input data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}" inputmode="decimal" placeholder="숫자만 입력 (예: 140)"></label>`;
          return `<label>${esc(c.title)}<input class="txt" data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}" ${isLockedEquip ? 'disabled placeholder="자동 추출기를 쓰지 않음"' : ''}></label>`;
        }).join('')}</div>
      </div>`;
    }).join('');
  }

  function cellChanged(e) {
    const input = e.target.closest('[data-cell]');
    if (!input) return;
    const spec = SHEETS.find((s) => s.id === input.dataset.cell);
    const ws = sheets.get(input.dataset.cell);
    ws?.setValueFromCoords(+input.dataset.ci, +input.dataset.ri, input.value, true);
    applyAll(spec);
    if (+input.dataset.ci === EXT_METHOD_LOCK.methodCol && spec.id === EXT_METHOD_LOCK.sheetId) renderSimple(spec);
    if (+input.dataset.ci === PRETREAT_UNIT.col && spec.id === PRETREAT_UNIT.sheetId) renderSimple(spec);
  }

  function setMode(next) {
    mode = next;
    $('logTabSimple').classList.toggle('on', mode === 'simple');
    $('logTabSheet').classList.toggle('on', mode === 'sheet');
    SHEETS.forEach((s) => {
      $(`${s.id}_simple`).closest('.io-simple').hidden = mode !== 'simple';
      $(`${s.id}_sheet`).closest('.io-sheet').hidden = mode !== 'sheet';
      if (mode === 'simple') renderSimple(s);
    });
  }

  async function ocrInto(file) {
    if (mode === 'sheet') {
      const sel = jspreadsheet.current?.selectedCell;
      if (!sel) { alert('먼저 채울 칸을 하나 눌러서 선택한 뒤 사진을 찍어 주세요.'); return; }
      try {
        const text = await recognizeText(file);
        const line = text.split('\n').map((s) => s.trim()).find(Boolean) || '';
        jspreadsheet.current.setValueFromCoords(+sel[0], +sel[1], line, true);
      } catch (e) { alert('글자 인식 실패: ' + e.message); }
      return;
    }
    const target = document.activeElement?.closest('[data-cell]');
    if (!target) { alert('먼저 채울 칸을 하나 눌러서 선택한 뒤 사진을 찍어 주세요.'); return; }
    try {
      const text = await recognizeText(file);
      const line = text.split('\n').map((s) => s.trim()).find(Boolean) || '';
      target.value = line;
      target.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) { alert('글자 인식 실패: ' + e.message); }
  }

  // ---------- 목록(저장된 기록) ----------
  let activeId = null;

  function hasData(rows) {
    return (rows || []).some((row) => (row || []).some((v) => String(v ?? '').trim() !== ''));
  }

  function furthestStep(data) {
    let idx = -1;
    SHEETS.forEach((s, i) => { if (hasData(data.sheets?.[i]?.rows)) idx = i; });
    return idx;
  }

  function fmtTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function updateActiveIndicator() {
    const el = $('logActiveRecord');
    if (activeId) {
      const rec = loadRecords().find((r) => r.id === activeId);
      el.textContent = rec ? `목록에 저장됨${cloudAvailable() ? ' · 서버 백업(30일)' : ''} · 마지막 저장 ${fmtTime(rec.updatedAt)}` : '아직 목록에 저장하지 않았어요 — 새로고침·탭을 닫으면 사라져요.';
    } else {
      el.textContent = '아직 목록에 저장하지 않았어요 — 새로고침·탭을 닫으면 사라져요.';
    }
    $('logComplete').hidden = !activeId;
  }

  function renderRecordList() {
    const host = $('logRecordList');
    const list = loadRecords().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    if (!list.length) { host.innerHTML = '<p class="logrec-empty">아직 저장된 기록이 없어요. 아래 표를 입력하고 "목록에 저장"을 눌러 보세요.</p>'; return; }
    host.innerHTML = list.map((rec) => {
      const idx = furthestStep(rec.data);
      const label = idx < 0 ? '비어 있음' : `${SHEETS[idx].title}까지 입력`;
      const title = esc(`${rec.data.author || '(이름 없음)'} · ${rec.data.date || ''}`);
      return `
      <div class="logrec-item${rec.id === activeId ? ' on' : ''}" data-open="${esc(rec.id)}" role="button" tabindex="0">
        <div class="lr-main">
          <div class="lr-title">${title}</div>
          <div class="lr-sub">마지막 저장 ${fmtTime(rec.updatedAt)}</div>
        </div>
        <span class="lr-badge">${esc(label)}</span>
        <button type="button" class="lr-del" data-del="${esc(rec.id)}" title="목록에서 삭제">✕</button>
      </div>`;
    }).join('');
  }

  function resetEditor() {
    $('logAuthor').value = '';
    $('logDate').value = todayStr();
    $('logDatePick').value = todayStr();
    $('logDate').classList.remove('bad');
    SHEETS.forEach((s) => { sheets.get(s.id)?.setData(padded(s, [])); applyAll(s); if (mode === 'simple') renderSimple(s); });
  }

  function applyRecordData(data) {
    $('logAuthor').value = data.author || '';
    $('logDate').value = data.date || todayStr();
    $('logDatePick').value = DATE_RE.test($('logDate').value) ? $('logDate').value : todayStr();
    $('logDate').classList.remove('bad');
    SHEETS.forEach((s, i) => {
      sheets.get(s.id)?.setData(padded(s, data.sheets?.[i]?.rows ?? []));
      applyAll(s);
      if (mode === 'simple') renderSimple(s);
    });
  }

  function startNewRecord() {
    activeId = null;
    resetEditor();
    updateActiveIndicator();
    renderRecordList();
  }

  function saveRecord() {
    const data = collectData();
    const records = loadRecords();
    const now = new Date().toISOString();
    let rec;
    if (activeId) {
      rec = records.find((r) => r.id === activeId);
      if (rec) { rec.data = data; rec.updatedAt = now; }
      else { rec = { id: activeId, data, updatedAt: now }; records.push(rec); }
    } else {
      activeId = newId();
      rec = { id: activeId, data, updatedAt: now };
      records.push(rec);
    }
    saveRecords(records);
    updateActiveIndicator();
    renderRecordList();
    if (cloudAvailable()) cloudPush(rec).then(() => updateActiveIndicator());
  }

  function openRecord(id) {
    const rec = loadRecords().find((r) => r.id === id);
    if (!rec) return;
    activeId = id;
    applyRecordData(rec.data);
    updateActiveIndicator();
    renderRecordList();
  }

  function removeRecord(id) {
    saveRecords(loadRecords().filter((r) => r.id !== id));
    if (activeId === id) { activeId = null; resetEditor(); updateActiveIndicator(); }
    renderRecordList();
    if (cloudAvailable()) cloudDelete(id);
  }

  // 로그인한 사람의 Firestore 백업과 이 브라우저의 목록을 맞춘다(최선 노력 — 실패해도 로컬 목록은 그대로 씀).
  // 서버가 더 최신이면(다른 기기에서 저장) 받아오고, 이 기기가 더 최신이거나 서버에 없으면 올려 백업한다.
  async function syncCloud() {
    if (!cloudAvailable()) return;
    const remote = await cloudPull();
    if (!remote.length && !loadRecords().length) return;
    const byId = new Map(loadRecords().map((r) => [r.id, r]));
    let changed = false;
    for (const r of remote) {
      const loc = byId.get(r.id);
      if (!loc || (r.updatedAt || '') > (loc.updatedAt || '')) { byId.set(r.id, r); changed = true; }
    }
    const merged = [...byId.values()];
    if (changed) { saveRecords(merged); renderRecordList(); }
    const remoteIds = new Map(remote.map((r) => [r.id, r]));
    merged.forEach((r) => {
      const rem = remoteIds.get(r.id);
      if (!rem || (r.updatedAt || '') > (rem.updatedAt || '')) cloudPush(r);
    });
  }

  async function completeRecord() {
    if (!activeId) return;
    if (!confirm('지금 입력한 내용을 HWPX로 내보낸 뒤, 목록에서 이 기록을 삭제할까요?')) return;
    try {
      await exportHwpx();
    } catch (e) {
      alert('HWPX 내보내기 실패: ' + e.message);
      return;
    }
    removeRecord(activeId);
  }

  $('logSheets').innerHTML = SHEETS.map((s) => `
    <section class="card">
      <div class="chead"><span class="step">${s.num}</span><h2>${s.title}</h2>${s.example ? `<span class="hint">${s.example}</span>` : ''}</div>
      <div class="io-simple"><div id="${s.id}_simple"></div></div>
      <div class="io-sheet" hidden><div class="scroll" id="${s.id}_sheet"></div></div>
      <div class="row" style="margin-top:10px">
        <button type="button" data-add="${s.id}">➕ 행 추가</button>
        <button type="button" data-clear="${s.id}">🗑️ 지우기</button>
        <button type="button" data-ocr-btn="${s.id}" title="카메라로 찍으면 선택해 둔 칸에 인식된 글자를 넣어요 (이 기기 안에서만 처리, 한/영)">📷 카메라 OCR 인식 (선택)</button>
        <input type="file" accept="image/*" capture="environment" data-ocr="${s.id}" hidden>
      </div>
    </section>`).join('');

  SHEETS.forEach(buildSheet);
  setMode('simple');
  updateActiveIndicator();
  renderRecordList();
  syncCloud();
  window.addEventListener('authtools', () => syncCloud()); // 로그인·팀 배정이 확인된 뒤 다시 맞춘다(팀원이 올린 기록도 받아 옴)

  $('logTabSimple').addEventListener('click', () => setMode('simple'));
  $('logTabSheet').addEventListener('click', () => setMode('sheet'));
  $('logSample').addEventListener('click', loadSample);
  $('logSaveRecord').addEventListener('click', saveRecord);
  $('logComplete').addEventListener('click', completeRecord);
  $('logNewRecord').addEventListener('click', () => {
    if (activeId || collectData().sheets.some((s) => hasData(s.rows))) {
      if (!confirm('지금 입력 중인 내용은 저장하지 않으면 사라져요. 새 기록을 시작할까요?')) return;
    }
    startNewRecord();
  });
  $('logRecordList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      if (confirm('이 기록을 목록에서 삭제할까요? 되돌릴 수 없어요.')) removeRecord(del.dataset.del);
      return;
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      if (activeId && activeId !== open.dataset.open && collectData().sheets.some((s) => hasData(s.rows))) {
        if (!confirm('지금 입력 중인 내용은 저장하지 않으면 사라져요. 다른 기록을 열까요?')) return;
      }
      openRecord(open.dataset.open);
    }
  });
  $('logSheets').addEventListener('click', (e) => {
    const addId = e.target.closest('[data-add]')?.dataset.add;
    if (addId) { sheets.get(addId)?.insertRow(); if (mode === 'simple') renderSimple(SHEETS.find((s) => s.id === addId)); return; }
    const clearId = e.target.closest('[data-clear]')?.dataset.clear;
    if (clearId) { if (confirm('이 표의 내용을 모두 지울까요? 되돌릴 수 없어요.')) clearSheet(SHEETS.find((s) => s.id === clearId)); return; }
    const ocrId = e.target.closest('[data-ocr-btn]')?.dataset.ocrBtn;
    if (ocrId) { document.querySelector(`input[data-ocr="${ocrId}"]`)?.click(); return; }
    const del = e.target.closest('[data-delrow]');
    if (del) {
      const spec = SHEETS.find((s) => s.id === del.dataset.delrow);
      sheets.get(spec.id)?.deleteRow(+del.dataset.ri);
      renderSimple(spec);
    }
  });
  $('logSheets').addEventListener('change', (e) => {
    cellChanged(e);
    const id = e.target.dataset?.ocr;
    if (id && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; ocrInto(f); }
  });

  function collectData() {
    return {
      author: $('logAuthor').value.trim(),
      date: $('logDate').value,
      sheets: SHEETS.map((s) => ({ title: s.title, columns: s.columns.map((c) => c.title), rows: sheets.get(s.id)?.getData() ?? [] })),
    };
  }

  function name() {
    return `LabLoger_${($('logDate').value || todayStr()).replaceAll('-', '')}`.replace(/[\\/:*?"<>|]/g, '_');
  }

  async function report() {
    const model = buildModel(collectData());
    return { model, pages: renderPages(model, {}) };
  }

  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${(nameOverride || name()).replace(/[\\/:*?"<>|]/g, '_')}_진단검사기록.hwpx`);
  }

  return { report, exportHwpx, name };
}
