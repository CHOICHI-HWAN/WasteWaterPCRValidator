// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내부정도관리 탭: 시약 / 인력 / 장비 3종의 계획·평가결과를 입력해 미리보기·HWPX로 내보낸다.
// 가볍게: 다른 베타 탭(Probit·7500FAST·PRNT)처럼 서버·저장 없음 — 입력 뒤 바로 내보내는 용도.
import { buildReagentModel, buildPersonnelModel, buildEquipmentModel, renderPages, buildHwpx } from './qc-report.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeName = (s) => String(s ?? '').replace(/[\\/:*?"<>|]/g, '_');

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

// ---------- 1. 시약: 간편 입력 + 스프레드시트(기존시약/신규시약) ----------
const REAGENT_SHEETS = [
  { id: 'qcrExisting', title: '기존시약', example: '예) RealStar Filovirus Screen RT-PCR Kit, LOT2026B, 2027-03-31',
    columns: [{ title: '시약명', width: 240 }, { title: 'Lot', width: 140 }, { title: 'Expire date (YYYY-MM-DD)', width: 190 }],
    sample: [['RealStar Filovirus Screen RT-PCR Kit (가상 예시)', 'LOT2026B', '2027-03-31']] },
  { id: 'qcrNew', title: '신규시약', example: '',
    columns: [{ title: '시약명', width: 240 }, { title: 'Lot', width: 140 }, { title: 'Expire date (YYYY-MM-DD)', width: 190 }],
    sample: [['Qiagen QIAamp Viral RNA Mini Kit (가상 예시)', 'LOT2026C', '2028-01-31']] },
];

function initReagent({ $, saveBlob }) {
  const sheets = new Map();
  let mode = 'simple';
  wireDateField($, 'qcrDate', 'qcrDatePick');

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
        allowRenameColumn: false, allowComments: false, columnSorting: false, columnDrag: false, rowDrag: false, search: false, tableOverflow: false, wordWrap: false,
      }],
      toolbar: false,
    });
    sheets.set(spec.id, Array.isArray(r) ? r[0] : r.worksheets?.[0] ?? r);
    // Jspreadsheet CE의 변경 이벤트가 이 버전에서 자동으로는 안 불려서(logger-ui.js와 같은 문제),
    // 편집 조작(mouseup/keyup) 뒤에 간편 입력 쪽을 직접 다시 그려서 값을 맞춘다.
    host.addEventListener('mouseup', () => setTimeout(() => { if (mode === 'simple') renderSimple(spec); }, 30));
    host.addEventListener('keyup', () => setTimeout(() => { if (mode === 'simple') renderSimple(spec); }, 30));
  }

  function renderSimple(spec) {
    const host = document.getElementById(`${spec.id}_simple`);
    const rows = sheets.get(spec.id)?.getData() ?? [];
    host.innerHTML = rows.map((row, ri) => `
      <div class="simple-row">
        <div class="simple-row-head"><b>#${ri + 1}</b><button type="button" class="linkbtn" data-delrow="${spec.id}" data-ri="${ri}">✕ 삭제</button></div>
        <div class="row">${spec.columns.map((c, ci) => {
          const name = `${spec.id}__${ri}__${ci}`;
          return `<label>${esc(c.title)}<input class="txt" data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}"></label>`;
        }).join('')}</div>
      </div>`).join('');
  }

  function cellChanged(e) {
    const input = e.target.closest('[data-cell]');
    if (!input) return;
    sheets.get(input.dataset.cell)?.setValueFromCoords(+input.dataset.ci, +input.dataset.ri, input.value, true);
  }

  function clearSheet(spec) {
    sheets.get(spec.id)?.setData(padded(spec, []));
    if (mode === 'simple') renderSimple(spec);
  }

  function loadSample() {
    REAGENT_SHEETS.forEach((s) => { sheets.get(s.id)?.setData(padded(s, s.sample)); if (mode === 'simple') renderSimple(s); });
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

  $('qcrTabSimple').addEventListener('click', () => setMode('simple'));
  $('qcrTabSheet').addEventListener('click', () => setMode('sheet'));
  $('qcrSample').addEventListener('click', loadSample);
  $('qcrSheets').addEventListener('click', (e) => {
    const addId = e.target.closest('[data-add]')?.dataset.add;
    if (addId) { sheets.get(addId)?.insertRow(); if (mode === 'simple') renderSimple(REAGENT_SHEETS.find((s) => s.id === addId)); return; }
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

  function collectData() {
    return {
      author: $('qcrAuthor').value.trim(),
      date: $('qcrDate').value,
      existing: sheets.get('qcrExisting')?.getData() ?? [],
      new: sheets.get('qcrNew')?.getData() ?? [],
    };
  }
  function name() { return safeName(`내부정도관리_시약_${($('qcrDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildReagentModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_내부정도관리(시약)_결과서.hwpx`);
  }
  return { report, exportHwpx, name };
}

// ---------- 2. 인력: 기존/신규 × 주실험자/대체자 인원수 → 이름 입력칸 ----------
const PERSON_CATS = [
  { key: 'existingMain', label: '기존 주실험자', countId: 'qcpExMainCnt', listId: 'qcpExMainList' },
  { key: 'existingSub', label: '기존 대체자', countId: 'qcpExSubCnt', listId: 'qcpExSubList' },
  { key: 'newMain', label: '신규 주실험자', countId: 'qcpNewMainCnt', listId: 'qcpNewMainList' },
  { key: 'newSub', label: '신규 대체자', countId: 'qcpNewSubCnt', listId: 'qcpNewSubList' },
];

function initPersonnel({ $, saveBlob }) {
  wireDateField($, 'qcpDate', 'qcpDatePick');
  const names = { existingMain: [], existingSub: [], newMain: [], newSub: [] };
  const clampCount = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(0, Math.min(99, n)) : 0; };

  function renderList(cat) {
    const n = clampCount($(cat.countId).value);
    const arr = names[cat.key];
    arr.length = n;
    for (let i = 0; i < n; i++) if (!arr[i]) arr[i] = '';
    $(cat.listId).innerHTML = n
      ? Array.from({ length: n }, (_, i) => `<label>${esc(cat.label)} ${i + 1} 이름<input class="txt" data-pname="${cat.key}" data-pi="${i}" value="${esc(arr[i] || '')}" placeholder="이름"></label>`).join('')
      : '<p class="note">인원수를 입력하면 이름 입력칸이 나와요.</p>';
  }

  PERSON_CATS.forEach((cat) => {
    $(cat.countId).value = '0';
    renderList(cat);
    $(cat.countId).addEventListener('input', () => renderList(cat));
  });

  $('qcPersonnelLists').addEventListener('input', (e) => {
    const input = e.target.closest('[data-pname]');
    if (!input) return;
    names[input.dataset.pname][+input.dataset.pi] = input.value;
  });

  function collectData() {
    return {
      author: $('qcpAuthor').value.trim(),
      date: $('qcpDate').value,
      existingMain: names.existingMain.slice(),
      existingSub: names.existingSub.slice(),
      newMain: names.newMain.slice(),
      newSub: names.newSub.slice(),
    };
  }
  function name() { return safeName(`내부정도관리_인력_${($('qcpDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildPersonnelModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_내부정도관리(인력)_결과서.hwpx`);
  }
  return { report, exportHwpx, name };
}

// ---------- 3. 장비: 기존장비/신규장비 장비명 목록 ----------
function initEquipment({ $, saveBlob }) {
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

  function collectData() {
    return {
      author: $('qceAuthor').value.trim(),
      date: $('qceDate').value,
      existing: lists.existing.slice(),
      new: lists.new.slice(),
    };
  }
  function name() { return safeName(`내부정도관리_장비_${($('qceDate').value || todayStr()).replaceAll('-', '')}`); }
  async function report() { const model = buildEquipmentModel(collectData()); return { model, pages: renderPages(model, {}) }; }
  async function exportHwpx(nameOverride) {
    if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
    const { model } = await report();
    const blob = await buildHwpx(model, {}, { JSZip });
    saveBlob(blob, `${safeName(nameOverride) || name()}_내부정도관리(장비)_결과서.hwpx`);
  }
  return { report, exportHwpx, name };
}

export function initQc({ $, saveBlob }) {
  const reagent = initReagent({ $, saveBlob });
  const personnel = initPersonnel({ $, saveBlob });
  const equipment = initEquipment({ $, saveBlob });

  function setSub(next) {
    $('qcSubReagent').classList.toggle('on', next === 'reagent');
    $('qcSubPersonnel').classList.toggle('on', next === 'personnel');
    $('qcSubEquipment').classList.toggle('on', next === 'equipment');
    $('qcReagentSection').hidden = next !== 'reagent';
    $('qcPersonnelSection').hidden = next !== 'personnel';
    $('qcEquipmentSection').hidden = next !== 'equipment';
  }
  $('qcSubReagent').addEventListener('click', () => setSub('reagent'));
  $('qcSubPersonnel').addEventListener('click', () => setSub('personnel'));
  $('qcSubEquipment').addEventListener('click', () => setSub('equipment'));
  setSub('reagent');

  return { reagent, personnel, equipment };
}
