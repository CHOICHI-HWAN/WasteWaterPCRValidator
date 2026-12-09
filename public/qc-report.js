// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내부정도관리(시약/인력/장비) 결과서: 다른 탭과 같은 서식(title/approval/h/table 블록)으로 미리보기·HWPX를 만든다.
// 렌더러 자체는 다시 만들지 않고 /eds-report.js의 renderPages·buildHwpx를 그대로 가져다 쓴다.
import { renderPages, buildHwpx } from './eds-report.js';

const APPROVAL_ROLES = ['실무자', '중간관리자', '관리자'];
const authorLine = (data) => ({ t: 'p', small: true, center: true, text: `작성자: ${data.author || '–'}  ·  작성일: ${data.date || '–'}` });
const filledRows = (rows) => (rows || []).filter((r) => r.some((v) => String(v ?? '').trim() !== ''));

// data: { author, date, existing: [[시약명,Lot,Expire date], ...], new: [...] }
export function buildReagentModel(data) {
  const head = ['시약명', 'Lot', 'Expire date'];
  const ex = filledRows(data.existing);
  const nw = filledRows(data.new);
  return [
    { t: 'title', text: '내부정도관리(시약) 계획/평가결과' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'h', text: '1. 기존시약' },
    { t: 'table', small: true, head, rows: ex.length ? ex : [head.map(() => '')] },
    { t: 'h', text: '2. 신규시약' },
    { t: 'table', small: true, head, rows: nw.length ? nw : [head.map(() => '')] },
  ];
}

// data: { author, date, existingMain:[이름...], existingSub:[...], newMain:[...], newSub:[...] }
export function buildPersonnelModel(data) {
  const head = ['구분', '역할', '인원수', '이름'];
  const row = (g, role, arr) => [g, role, String((arr || []).length), (arr || []).filter((n) => String(n ?? '').trim()).join(', ') || '–'];
  return [
    { t: 'title', text: '내부정도관리(인력) 계획/평가결과' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'h', text: '1. 기존 인력' },
    { t: 'table', small: true, head, rows: [row('기존', '주실험자', data.existingMain), row('기존', '대체자', data.existingSub)] },
    { t: 'h', text: '2. 신규 인력' },
    { t: 'table', small: true, head, rows: [row('신규', '주실험자', data.newMain), row('신규', '대체자', data.newSub)] },
  ];
}

// data: { author, date, existing:[장비명...], new:[...] }
export function buildEquipmentModel(data) {
  const head = ['장비명'];
  const ex = (data.existing || []).filter((n) => String(n ?? '').trim());
  const nw = (data.new || []).filter((n) => String(n ?? '').trim());
  return [
    { t: 'title', text: '내부정도관리(장비) 계획/평가결과' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'h', text: '1. 기존장비' },
    { t: 'table', small: true, head, rows: ex.length ? ex.map((n) => [n]) : [['']] },
    { t: 'h', text: '2. 신규장비' },
    { t: 'table', small: true, head, rows: nw.length ? nw.map((n) => [n]) : [['']] },
  ];
}

export { renderPages, buildHwpx };
