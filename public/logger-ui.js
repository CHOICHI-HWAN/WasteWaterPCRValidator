// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// LabLoger 탭: 진단검사 기록(검체 접수 → 전처리 → 핵산추출 → 유전자증폭)을 스프레드시트 형식으로 입력한다.
// 가볍게: 서버·저장 없음 — 이 탭을 열어 둔 동안만 메모리(Jspreadsheet CE)에 있다.
import { recognizeText } from './ocr-lite.js';

const SHEETS = [
  {
    id: 'logRecv', title: '1. 검체 접수', example: '예) P0001, 26-HP-EV-002, 전혈, 적',
    columns: [
      { title: '방통번호', width: 110 },
      { title: '기관검체고유번호', width: 150 },
      { title: '검체종류', width: 100 },
      { title: '적/부', width: 70, type: 'dropdown', source: ['적', '부'] },
    ],
  },
  {
    id: 'logPre', title: '2. 검체 전처리', example: '예) 26-HP-EV-002, 140X, 26-HP-EV-002-01~05, 5EA',
    columns: [
      { title: '기관검체고유번호', width: 150 },
      { title: '전처리사용량', width: 110 },
      { title: '잔여검체 고유번호', width: 170 },
      { title: '수량', width: 80 },
    ],
  },
  {
    id: 'logExt', title: '3. 핵산추출방법', example: '',
    columns: [
      { title: '추출방법', width: 110 },
      { title: '추출장비', width: 110 },
      { title: '추출시약', width: 110 },
      { title: '추출시약 lot/Ex date', width: 170 },
    ],
  },
  {
    id: 'logAmp', title: '4. 유전자증폭', example: '',
    columns: [
      { title: '증폭시약', width: 110 },
      { title: '증폭시약 lot/Ex date', width: 170 },
      { title: '증폭장비', width: 110 },
      { title: '장비고유번호', width: 110 },
      { title: 'Raw data file 명', width: 150 },
    ],
  },
];

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function initLogger({ $ }) {
  const sheets = new Map(); // id -> jspreadsheet worksheet instance
  $('logDate').value = todayStr(); // <input type=date>의 value는 항상 YYYY-MM-DD

  function buildSheet(spec) {
    const host = document.getElementById(spec.id);
    if (typeof jspreadsheet === 'undefined') { host.innerHTML = '<p class="note">스프레드시트 라이브러리를 불러오지 못했어요. 새로고침해 주세요.</p>'; return; }
    const cols = spec.columns.map((c) => ({ type: c.type || 'text', title: c.title, width: c.width, ...(c.source ? { source: c.source } : {}) }));
    const r = jspreadsheet(host, {
      worksheets: [{
        data: Array.from({ length: 3 }, () => spec.columns.map(() => '')),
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
    const ws = sheets.get(spec.id);
    if (!ws) return;
    ws.setData(Array.from({ length: 3 }, () => spec.columns.map(() => '')));
  }

  async function ocrInto(file) {
    const sel = jspreadsheet.current?.selectedCell;
    if (!sel) { alert('먼저 채울 칸을 하나 눌러서 선택한 뒤 사진을 찍어 주세요.'); return; }
    try {
      const text = await recognizeText(file);
      const line = text.split('\n').map((s) => s.trim()).find(Boolean) || '';
      jspreadsheet.current.setValueFromCoords(+sel[0], +sel[1], line, true);
    } catch (e) { alert('글자 인식 실패: ' + e.message); }
  }

  $('logSheets').innerHTML = SHEETS.map((s) => `
    <section class="card">
      <div class="chead"><h2>${s.title}</h2>${s.example ? `<span class="hint">${s.example}</span>` : ''}</div>
      <div class="scroll" id="${s.id}"></div>
      <div class="row" style="margin-top:10px">
        <button type="button" class="linkbtn" data-add="${s.id}">➕ 행 추가</button>
        <button type="button" class="linkbtn" data-clear="${s.id}">🗑️ 지우기</button>
        <label class="chk" title="사진을 찍으면 선택해 둔 칸에 인식된 글자를 넣어요 (이 기기 안에서만 처리, 한/영)"><input type="file" accept="image/*" capture="environment" data-ocr="${s.id}" hidden>📷 사진으로 인식 (선택)</label>
      </div>
    </section>`).join('');

  SHEETS.forEach(buildSheet);

  $('logSheets').addEventListener('click', (e) => {
    const addId = e.target.closest('[data-add]')?.dataset.add;
    if (addId) { sheets.get(addId)?.insertRow(); return; }
    const clearId = e.target.closest('[data-clear]')?.dataset.clear;
    if (clearId) { if (confirm('이 표의 내용을 모두 지울까요? 되돌릴 수 없어요.')) clearSheet(SHEETS.find((s) => s.id === clearId)); }
  });
  $('logSheets').addEventListener('change', (e) => {
    const id = e.target.dataset?.ocr;
    if (id && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; ocrInto(f); }
  });
}
