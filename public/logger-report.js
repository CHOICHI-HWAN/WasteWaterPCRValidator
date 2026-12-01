// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// LabLoger 결과서: 다른 탭과 같은 서식(title/approval/h/table 블록, template.hwpx)으로 미리보기·HWPX를 만든다.
// 렌더러 자체는 다시 만들지 않고 /eds-report.js의 renderPages·buildHwpx를 그대로 가져다 쓴다.
import { renderPages, buildHwpx } from './eds-report.js';
import { APP_INFO } from './version.js';

// data: { author, date, sheets: [{ title, columns, rows }] }
export function buildModel(data) {
  const B = [];
  B.push({ t: 'title', text: 'LabLoger 진단검사 기록' });
  B.push({ t: 'approval', roles: ['실무자', '중간관리자', '관리자'] });
  B.push({ t: 'p', small: true, center: true, text: `실험자: ${data.author || '–'}  ·  실험 날짜: ${data.date || '–'}  ·  생성: ${APP_INFO.name} LabLoger  ·  ${new Date().toLocaleString('ko-KR', { hour12: false })}` });
  data.sheets.forEach((s, i) => {
    B.push({ t: 'h', text: `${i + 1}. ${s.title}` });
    const rows = s.rows.filter((r) => r.some((v) => String(v ?? '').trim()));
    B.push({ t: 'table', small: true, head: s.columns, rows: rows.length ? rows : [s.columns.map(() => '')] });
  });
  return B;
}

export { renderPages, buildHwpx };
