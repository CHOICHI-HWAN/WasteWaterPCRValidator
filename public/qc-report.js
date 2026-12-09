// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내부정도관리(시약/인력/장비) 결과서: 다른 탭과 같은 서식(title/approval/h/table 블록)으로 미리보기·HWPX를 만든다.
// 렌더러 자체는 다시 만들지 않고 /eds-report.js의 renderPages·buildHwpx를 그대로 가져다 쓴다.
// "계획"(입력한 내용을 그대로 문서로)과 "평가결과"(계획서 첨부 + eds 결과를 더해 평가)를 구분해서 만든다.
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
    { t: 'title', text: '내부정도관리(시약) 계획' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'h', text: '1. 기존시약' },
    { t: 'table', small: true, head, rows: ex.length ? ex : [head.map(() => '')] },
    { t: 'h', text: '2. 신규시약' },
    { t: 'table', small: true, head, rows: nw.length ? nw : [head.map(() => '')] },
  ];
}

// data: { author, date, existingMain, existingSub, newMain, newSub } — 각각 인원수(숫자). 이름은 개인정보라 적지 않고
// 문서에는 칸만 비워 둬서 수기로 적게 한다.
export function buildPersonnelModel(data) {
  const head = ['구분', '역할', '인원수', '이름(수기 작성)'];
  const row = (g, role, n) => [g, role, String(n || 0), ''];
  return [
    { t: 'title', text: '내부정도관리(인력) 계획' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'p', small: true, text: '※ 개인정보 보호를 위해 이름은 시스템에 입력하지 않아요 — 출력한 뒤 "이름(수기 작성)" 칸에 손으로 적어 주세요.' },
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
    { t: 'title', text: '내부정도관리(장비) 계획' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'h', text: '1. 기존장비' },
    { t: 'table', small: true, head, rows: ex.length ? ex.map((n) => [n]) : [['']] },
    { t: 'h', text: '2. 신규장비' },
    { t: 'table', small: true, head, rows: nw.length ? nw.map((n) => [n]) : [['']] },
  ];
}

const TOPIC_LABEL = { reagent: '시약', personnel: '인력', equipment: '장비' };
const WELL_TAG_LABEL = {
  reagent: { 'ext-new': '추출시약·신규', 'ext-old': '추출시약·기존', 'amp-new': '증폭시약·신규', 'amp-old': '증폭시약·기존' },
  personnel: { new: '신규인력', old: '기존인력' },
  equipment: { new: '신규장비', old: '기존장비' },
};

// data: { author, date, planFileName, opinion, verdict, edsSummary?: [{sample,target,n,pos,mean}], edsWells?: [{well,sample}], wellTags?: {well: tag} }
export function buildEvalModel(topic, data) {
  const B = [
    { t: 'title', text: `내부정도관리(${TOPIC_LABEL[topic] ?? topic}) 평가결과` },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    { t: 'h', text: '1. 첨부 계획서' },
    { t: 'p', text: data.planFileName ? `첨부: ${data.planFileName}` : '첨부된 계획서 없음' },
  ];
  let n = 2;
  if (data.edsSummary) {
    B.push({ t: 'h', text: `${n++}. 유전자증폭(eds) 결과 요약` });
    const head = ['시료', '표적', '반복', '양성', 'Ct 평균'];
    const rows = data.edsSummary.map((r) => [r.sample, r.target, String(r.n), String(r.pos), r.mean != null ? r.mean.toFixed(2) : '–']);
    B.push({ t: 'table', small: true, head, rows: rows.length ? rows : [head.map(() => '')] });
  }
  if (data.edsWells?.length) {
    const tagLabel = WELL_TAG_LABEL[topic] || {};
    const byTag = new Map();
    for (const w of data.edsWells) {
      const tag = data.wellTags?.[w.well]; if (!tag) continue;
      const wellCts = (data.edsSummary || []).flatMap((r) => (r.wells?.includes(w.well) ? [r] : []));
      const o = byTag.get(tag) ?? { label: tagLabel[tag] ?? tag, wells: 0, pos: 0, sum: 0 };
      o.wells++;
      for (const r of wellCts) if (r.mean != null) { o.pos++; o.sum += r.mean; }
      byTag.set(tag, o);
    }
    if (byTag.size) {
      B.push({ t: 'h', text: `${n++}. 신규/기존 비교` });
      const head = ['구분', '웰 수', 'Ct 평균'];
      const rows = [...byTag.values()].map((o) => [o.label, String(o.wells), o.pos ? (o.sum / o.pos).toFixed(2) : '–']);
      B.push({ t: 'table', small: true, head, rows });
    }
  }
  B.push({ t: 'h', text: `${n++}. 평가 의견` });
  B.push({ t: 'p', text: data.opinion || '–' });
  B.push({ t: 'p', text: `판정: ${data.verdict || '–'}` });
  return B;
}

export { renderPages, buildHwpx };
