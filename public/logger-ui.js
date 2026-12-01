// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// LabLoger 탭: 진단검사 기록(검체 접수 → 전처리 → 핵산추출 → 유전자증폭)을 입력한다.
// 간편 입력(줄마다 라벨 있는 칸)과 스프레드시트(Jspreadsheet CE) 두 가지 보기를 토글하고, 값은 항상 같이 움직인다(표준곡선 Ct 입력과 같은 방식).
// 가볍게: 서버·저장 없음 — 이 탭을 열어 둔 동안만 메모리에 있다.
import { recognizeText } from './ocr-lite.js';
import { buildModel, renderPages, buildHwpx } from './logger-report.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const SHEETS = [
  {
    id: 'logRecv', num: 1, title: '검체 접수', example: '예) P0001, 26-HP-EV-002, 전혈, 적',
    columns: [
      { title: '방통번호', width: 110 },
      { title: '기관검체고유번호', width: 150 },
      { title: '검체종류', width: 100 },
      { title: '적/부', width: 70, type: 'dropdown', source: ['적', '부'] },
    ],
    sample: [['P0001', '26-HP-EV-002', '전혈', '적'], ['P0002', '26-HP-EV-003', '전혈', '적'], ['P0003', '26-HP-EV-004', '비인두도말', '부']],
  },
  {
    id: 'logPre', num: 2, title: '검체 전처리', example: '예) 26-HP-EV-002, 140X, 26-HP-EV-002-01~05, 5EA',
    columns: [
      { title: '기관검체고유번호', width: 150 },
      { title: '전처리사용량', width: 110 },
      { title: '잔여검체 고유번호', width: 170 },
      { title: '수량', width: 80 },
    ],
    sample: [['26-HP-EV-002', '140X', '26-HP-EV-002-01~05', '5EA'], ['26-HP-EV-003', '140X', '26-HP-EV-003-01~05', '5EA'], ['26-HP-EV-004', '140X', '26-HP-EV-004-01~03', '3EA']],
  },
  {
    id: 'logExt', num: 3, title: '핵산추출방법', example: '',
    columns: [
      { title: '추출방법', width: 110 },
      { title: '추출장비', width: 110 },
      { title: '추출시약', width: 110 },
      { title: '추출시약 lot/Ex date', width: 170 },
    ],
    sample: [['자동 추출 (가상 예시)', 'MagNA Pure 96 (가상 예시)', 'MagNA Pure 96 DNA/Viral NA SV Kit (가상 예시)', 'LOT2026A / 2027-06-30']],
  },
  {
    id: 'logAmp', num: 4, title: '유전자증폭', example: '',
    columns: [
      { title: '증폭시약', width: 110 },
      { title: '증폭시약 lot/Ex date', width: 170 },
      { title: '증폭장비', width: 110 },
      { title: '장비고유번호', width: 110 },
      { title: 'Raw data file 명', width: 150 },
    ],
    sample: [['RealStar Filovirus Screen RT-PCR Kit (가상 예시)', 'LOT2026B / 2027-03-31', '실시간 PCR 장비 (가상 예시)', 'PCR-0001', '20261201_run01.eds']],
  },
];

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

  function padded(spec, rows) {
    const base = rows.map((r) => r.slice(0, spec.columns.length));
    while (base.length < 3) base.push(spec.columns.map(() => ''));
    return base;
  }

  function buildSheet(spec) {
    const host = document.getElementById(`${spec.id}_sheet`);
    if (typeof jspreadsheet === 'undefined') { host.innerHTML = '<p class="note">스프레드시트 라이브러리를 불러오지 못했어요. 새로고침해 주세요.</p>'; return; }
    const cols = spec.columns.map((c) => ({ type: c.type || 'text', title: c.title, width: c.width, ...(c.source ? { source: c.source } : {}) }));
    const r = jspreadsheet(host, {
      worksheets: [{
        data: padded(spec, []),
        columns: cols,
        minDimensions: [cols.length, 3],
        allowInsertRow: true, allowDeleteRow: true, allowInsertColumn: false, allowDeleteColumn: false,
        allowRenameColumn: false, allowComments: false, columnSorting: false, columnDrag: false, rowDrag: false, search: false, tableOverflow: true,
      }],
      toolbar: false,
    });
    sheets.set(spec.id, Array.isArray(r) ? r[0] : r.worksheets?.[0] ?? r);
  }

  function clearSheet(spec) {
    sheets.get(spec.id)?.setData(padded(spec, []));
    if (mode === 'simple') renderSimple(spec);
  }

  function loadSample() {
    $('logAuthor').value = $('logAuthor').value.trim() || '김하수';
    SHEETS.forEach((s) => { sheets.get(s.id)?.setData(padded(s, s.sample)); if (mode === 'simple') renderSimple(s); });
  }

  // ---------- 간편 입력(줄마다 라벨 있는 칸) ----------
  function renderSimple(spec) {
    const host = document.getElementById(`${spec.id}_simple`);
    const rows = sheets.get(spec.id)?.getData() ?? [];
    host.innerHTML = rows.map((row, ri) => `
      <div class="simple-row">
        <div class="simple-row-head"><b>#${ri + 1}</b><button type="button" class="linkbtn" data-delrow="${spec.id}" data-ri="${ri}">✕ 삭제</button></div>
        <div class="row">${spec.columns.map((c, ci) => {
          const name = `${spec.id}__${ri}__${ci}`;
          if (c.type === 'dropdown') return `<label>${esc(c.title)}<select data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}"><option value="">선택</option>${c.source.map((o) => `<option value="${esc(o)}" ${row[ci] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
          return `<label>${esc(c.title)}<input class="txt" data-cell="${spec.id}" data-ri="${ri}" data-ci="${ci}" name="${name}" value="${esc(row[ci] ?? '')}"></label>`;
        }).join('')}</div>
      </div>`).join('');
  }

  function cellChanged(e) {
    const input = e.target.closest('[data-cell]');
    if (!input) return;
    const ws = sheets.get(input.dataset.cell);
    ws?.setValueFromCoords(+input.dataset.ci, +input.dataset.ri, input.value, true);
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

  $('logSheets').innerHTML = SHEETS.map((s) => `
    <section class="card">
      <div class="chead"><span class="step">${s.num}</span><h2>${s.title}</h2>${s.example ? `<span class="hint">${s.example}</span>` : ''}</div>
      <div class="io-simple"><div id="${s.id}_simple"></div></div>
      <div class="io-sheet" hidden><div class="scroll" id="${s.id}_sheet"></div></div>
      <div class="row" style="margin-top:10px">
        <button type="button" data-add="${s.id}">➕ 행 추가</button>
        <button type="button" data-clear="${s.id}">🗑️ 지우기</button>
        <button type="button" data-ocr-btn="${s.id}" title="사진을 찍으면 선택해 둔 칸에 인식된 글자를 넣어요 (이 기기 안에서만 처리, 한/영)">📷 사진으로 인식 (선택)</button>
        <input type="file" accept="image/*" capture="environment" data-ocr="${s.id}" hidden>
      </div>
    </section>`).join('');

  SHEETS.forEach(buildSheet);
  setMode('simple');

  $('logTabSimple').addEventListener('click', () => setMode('simple'));
  $('logTabSheet').addEventListener('click', () => setMode('sheet'));
  $('logSample').addEventListener('click', loadSample);
  $('logSheets').addEventListener('click', (e) => {
    const addId = e.target.closest('[data-add]')?.dataset.add;
    if (addId) { sheets.get(addId)?.insertRow(); if (mode === 'simple') renderSimple(SHEETS.find((s) => s.id === addId)); return; }
    const clearId = e.target.closest('[data-clear]')?.dataset.clear;
    if (clearId) { if (confirm('이 표의 내용을 모두 지울까요? 되돌릴 수 없어요.')) clearSheet(SHEETS.find((s) => s.id === clearId)); return; }
    const ocrId = e.target.closest('[data-ocr-btn]')?.dataset.ocrBtn;
    if (ocrId) { $(`input[data-ocr="${ocrId}"]`).click(); return; }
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
