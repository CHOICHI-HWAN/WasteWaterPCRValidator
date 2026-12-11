// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내부정도관리(시약/인력/장비) 결과서: 다른 탭과 같은 서식(title/approval/h/table 블록)으로 미리보기·HWPX를 만든다.
// 렌더러 자체는 다시 만들지 않고 /eds-report.js의 renderPages·buildHwpx를 그대로 가져다 쓴다.
// "계획"(입력한 내용을 그대로 문서로)과 "평가결과"(계획서 첨부 + eds 결과를 더해 평가)를 구분해서 만든다.
import { renderPages, buildHwpx } from './eds-report.js';

const APPROVAL_ROLES = ['실무자', '중간관리자', '관리자'];
const authorLine = (data) => ({ t: 'p', small: true, center: true, text: `작성자: ${data.author || '–'}  ·  작성일: ${data.date || '–'}` });
// 평가시점·평가방법·평가물질·평가기준: 값이 있는 항목만 한 줄로 이어 붙인다(전부 비었으면 줄 자체를 만들지 않는다).
const planInfoLine = (parts) => {
  const filled = parts.filter(([, v]) => String(v ?? '').trim() !== '');
  if (!filled.length) return null;
  return { t: 'p', small: true, center: true, text: filled.map(([label, v]) => `${label}: ${v}`).join('  ·  ') };
};
const filledRows = (rows) => (rows || []).filter((r) => r.some((v) => String(v ?? '').trim() !== ''));

// 평가기준(정성/정량/정성+정량)에 따른 판정기준치를 한 줄로 요약한다 — 값이 비어 있으면(평가기준 미선택 등) 아예 줄을 만들지 않는다.
const QUANT_METHOD_LABEL = { CV: '변이계수(CV)', SD: '표준편차(SD)', ttest: 't-검정', ANOVA: 'ANOVA' };
function criteriaDetailLine(data) {
  const parts = [];
  if (data.criteria === '정성평가' || data.criteria === '정성+정량평가') {
    parts.push(`정성평가: 양성 일치율 ${data.qualPosRate ?? 100}% / 음성 일치율 ${data.qualNegRate ?? 100}%`);
  }
  if (data.criteria === '정량평가' || data.criteria === '정성+정량평가') {
    const m = data.quantMethod;
    if (m === 'CV') parts.push(`정량평가(${QUANT_METHOD_LABEL.CV}): CV ${data.quantCv ?? 5}% 미만`);
    else if (m === 'SD') parts.push(`정량평가(${QUANT_METHOD_LABEL.SD}): ±${data.quantSd ?? 2}SD 이내`);
    else if (m === 'ttest') parts.push(`정량평가(${QUANT_METHOD_LABEL.ttest}): 신뢰도 ${data.quantConfidence ?? 95}%(α=${data.quantConfidence === '90' ? '0.1' : '0.05'})`);
    else if (m === 'ANOVA') parts.push(`정량평가(${QUANT_METHOD_LABEL.ANOVA}): 유의수준 α=${data.quantAlpha ?? 0.05}`);
  }
  if (!parts.length) return null;
  return { t: 'p', small: true, center: true, text: parts.join('  ·  ') };
}

// 전체 계획서(큰 틀): 검사인력·장비·시약 관리계획을 한 장에 정리한다. 시약/인력/장비 "세부계획"은 이 문서 아래에 딸린다.
const MASTER_APPROVAL_ROLES = ['작성자', '실험실책임자', '운영책임자'];
// 입력 화면에서는 검사인력·장비·시약을 각각 따로 된 표(+행 추가)로 입력받고, 보고서에서만 "관리대상" 칸을 앞에 붙여 하나의 표로 합친다.
export const MASTER_CATEGORIES = [
  { key: 'personnel', label: '검사인력' },
  { key: 'equipment', label: '장비' },
  { key: 'reagent', label: '시약' },
];
// data: { date, disease, testMethod, cats: { personnel/equipment/reagent: [[관리시점,평가물질,평가방법,결과 판정기준,부적합시 조치사항], ...] }, relatedDocs }
export function buildMasterPlanModel(data) {
  const head = ['관리대상', '관리시점', '평가물질', '평가방법', '결과 판정기준', '부적합시 조치사항'];
  // 관리대상(검사인력·장비·시약)은 종이 서식처럼 그룹의 첫 줄에만 적고 나머지는 비워 둔다(줄마다 반복해서 지저분해 보이지 않게).
  const rows = MASTER_CATEGORIES.flatMap(({ key, label }) =>
    filledRows(data.cats?.[key]).map((r, i) => [i === 0 ? label : '', ...r.slice(0, 5)]));
  return [
    { t: 'title', text: '내부정도관리 계획서' },
    { t: 'approval', roles: MASTER_APPROVAL_ROLES },
    { t: 'p', small: true, text: `작성자: ${data.author || '–'}  ·  실험실책임자: ${data.labManager || '–'}  ·  운영책임자: ${data.opManager || '–'}  ·  작성일: ${data.date || '–'}` },
    { t: 'kv', rows: [['감염병명', data.disease || '–'], ['검사법명', data.testMethod || '–']] },
    { t: 'table', small: true, head, widths: [1.3, 1.5, 1.8, 3, 2.2, 2.2], rows: rows.length ? rows : [head.map(() => '')] },
    { t: 'p', small: true, text: `관련문서: ${data.relatedDocs || '–'}` },
  ];
}

// data: { author, date, timing, method, materialType, criteria, qcrExtOld/qcrExtNew/qcrAmpOld/qcrAmpNew: [[시약명,Lot,Expire date], ...] }
export function buildReagentModel(data) {
  const head = ['시약명', 'Lot', 'Expire date'];
  const section = (title, rows) => {
    const r = filledRows(rows);
    return [{ t: 'h', text: title }, { t: 'table', small: true, head, rows: r.length ? r : [head.map(() => '')] }];
  };
  const info = planInfoLine([['평가시점', data.timing], ['평가방법', data.method], ['평가물질', data.materialType], ['평가기준', data.criteria]]);
  const detail = criteriaDetailLine(data);
  return [
    { t: 'title', text: '내부정도관리(시약) 세부계획' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    ...(info ? [info] : []),
    ...(detail ? [detail] : []),
    ...section('1. 추출시약 - 기존', data.qcrExtOld),
    ...section('2. 추출시약 - 신규', data.qcrExtNew),
    ...section('3. 증폭시약 - 기존', data.qcrAmpOld),
    ...section('4. 증폭시약 - 신규', data.qcrAmpNew),
  ];
}

// data: { author, date, existingMain, existingSub, newMain, newSub } — 각각 인원수(숫자). 이름은 개인정보라 적지 않고
// 문서에는 칸만 비워 둬서 수기로 적게 한다.
export function buildPersonnelModel(data) {
  const head = ['구분', '역할', '인원수', '이름(수기 작성)'];
  const row = (g, role, n) => [g, role, String(n || 0), ''];
  const info = planInfoLine([['평가시점', data.timing], ['평가방법', data.method], ['평가기준', data.criteria]]);
  const detail = criteriaDetailLine(data);
  return [
    { t: 'title', text: '내부정도관리(인력) 세부계획' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    ...(info ? [info] : []),
    ...(detail ? [detail] : []),
    ...(data.material?.trim() ? [{ t: 'p', small: true, text: `평가물질: ${data.material.trim()}` }] : []),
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
  const info = planInfoLine([['평가시점', data.timing], ['평가방법', data.method], ['평가기준', data.criteria]]);
  const detail = criteriaDetailLine(data);
  return [
    { t: 'title', text: '내부정도관리(장비) 세부계획' },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
    ...(info ? [info] : []),
    ...(detail ? [detail] : []),
    ...(data.material?.trim() ? [{ t: 'p', small: true, text: `평가물질: ${data.material.trim()}` }] : []),
    { t: 'h', text: '1. 기존장비' },
    { t: 'table', small: true, head, rows: ex.length ? ex.map((n) => [n]) : [['']] },
    { t: 'h', text: '2. 신규장비' },
    { t: 'table', small: true, head, rows: nw.length ? nw.map((n) => [n]) : [['']] },
  ];
}

// ---- 통계: 비교군이 2개면 CV%, 3개 이상이면 일원분산분석(ANOVA) — 사용자 지정 ----
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const sdSample = (a) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };
const cvPct = (a) => { const m = mean(a); return m ? (sdSample(a) / m) * 100 : 0; };

// 정규화 불완전 베타함수(F분포 p-value 계산용, Numerical Recipes 방식)
function logGamma(x) {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
function betacf(x, a, b) {
  const MAXIT = 200, EPS = 3e-9, FPMIN = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d; let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
function incompleteBeta(x, a, b) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(x, a, b) / a : 1 - bt * betacf(1 - x, b, a) / b;
}
function fPValue(F, df1, df2) {
  if (!(F > 0) || df2 <= 0) return F === 0 ? 1 : null;
  return incompleteBeta(df2 / (df2 + df1 * F), df2 / 2, df1 / 2);
}
function oneWayAnova(groups) {
  const k = groups.length, allN = groups.reduce((s, g) => s + g.length, 0);
  const grand = mean(groups.flat());
  let ssB = 0, ssW = 0;
  for (const g of groups) { const m = mean(g); ssB += g.length * (m - grand) ** 2; for (const v of g) ssW += (v - m) ** 2; }
  const df1 = k - 1, df2 = allN - k;
  if (df2 <= 0) return { F: null, df1, df2, p: null };
  const msB = ssB / df1, msW = ssW / df2;
  const F = msW === 0 ? (msB === 0 ? 0 : Infinity) : msB / msW;
  return { F, df1, df2, p: fPValue(F, df1, df2) };
}

// 웰별 Ct(data.edsWells[i].targets[target] = {ct, detected})를 wellTags로 묶어 타겟마다 비교한다.
// forceMethod('cv'|'anova'|'sd')를 지정하면 그 방법을 그대로 쓰고, 지정하지 않으면 그룹이 2개면 CV%, 3개 이상이면 ANOVA로 자동 판정한다.
export function compareGroups(edsWells, wellTags, tagLabel, cvThreshold = 5, forceMethod) {
  const byTarget = new Map();
  for (const w of edsWells || []) {
    const tag = wellTags?.[w.well]; if (!tag) continue;
    for (const [target, v] of Object.entries(w.targets || {})) {
      if (!v?.detected || v.ct == null) continue;
      const key = target;
      const o = byTarget.get(key) ?? new Map();
      (o.get(tag) ?? o.set(tag, []).get(tag)).push(v.ct);
      byTarget.set(key, o);
    }
  }
  const results = [];
  for (const [target, byTag] of byTarget) {
    const tags = [...byTag.keys()];
    const groups = tags.map((t) => byTag.get(t));
    if (tags.length < 2) continue;
    const method = forceMethod || (tags.length === 2 ? 'cv' : 'anova');
    const groupRows = (extra) => tags.map((t, i) => ({ label: tagLabel[t] ?? t, n: groups[i].length, mean: mean(groups[i]), cv: cvPct(groups[i]), ...(extra ? extra(i) : {}) }));
    if (method === 'cv') {
      const cvs = groups.map(cvPct);
      const pass = cvs.every((v) => v <= cvThreshold);
      results.push({
        target, method: 'CV%', groups: groupRows(),
        pass, detail: `CV% ${cvs.map((v) => v.toFixed(2)).join(' / ')} (허용 ≤${cvThreshold}%)`,
      });
    } else if (method === 'sd') {
      const sds = groups.map(sdSample);
      const pass = sds.every((v) => v <= cvThreshold);
      results.push({
        target, method: 'SD', groups: groupRows((i) => ({ sd: sds[i] })),
        pass, detail: `SD ${sds.map((v) => v.toFixed(3)).join(' / ')} (허용 ≤${cvThreshold})`,
      });
    } else {
      const { F, df1, df2, p } = oneWayAnova(groups);
      const pass = p != null && p > 0.05;
      results.push({
        target, method: 'ANOVA', groups: groupRows(),
        pass, detail: F == null ? '자유도 부족으로 계산 불가' : `F(${df1},${df2})=${F.toFixed(3)}, p=${p != null ? p.toFixed(4) : '–'} (p>0.05면 군간 차이 없음으로 판단)`,
      });
    }
  }
  return results;
}

const TOPIC_LABEL = { reagent: '시약', personnel: '인력', equipment: '장비' };
const WELL_TAG_LABEL = {
  reagent: { 'ext-new': '추출시약·신규', 'ext-old': '추출시약·기존', 'amp-new': '증폭시약·신규', 'amp-old': '증폭시약·기존' },
  personnel: { new: '신규인력', old: '기존인력' },
  equipment: { new: '신규장비', old: '기존장비' },
};

// data: { author, date, evaluator, timing, method, material, disease?, extReagent?, ampReagent?, planFileName, opinion, verdict,
//   edsSummary?: [{sample,target,n,pos,mean}], edsWells?: [{well,sample,targets}], wellTags?: {well: tag}, cvThreshold?,
//   (시약 전용) extRepeat?, ampRepeat?, materialType?, posCount?, negCount?, criteria?, posMatch?, posTotal?, negMatch?, negTotal?, quantMethod? }
export function buildEvalModel(topic, data) {
  const B = [
    { t: 'title', text: `내부정도관리(${TOPIC_LABEL[topic] ?? topic}) 평가결과` },
    { t: 'approval', roles: APPROVAL_ROLES },
    authorLine(data),
  ];
  let n = 1;
  B.push({ t: 'h', text: `${n++}. 평가 개요` });
  const overview = [
    ['기관명', data.institution || '–'],
    ['담당자', data.manager || '–'],
    ['평가자', data.evaluator || '–'],
    ['평가시점', data.timing || '–'],
    ['평가방법', data.method || '–'],
    ['추출장비', data.extEquip || '–'],
    ['추출시약', data.extReagent || '–'],
    ['증폭장비', data.ampEquip || '–'],
    ['증폭시약', data.ampReagent || '–'],
    ['증폭조건', data.ampCondition || '–'],
  ];
  if (topic === 'personnel') overview.push(['감염병정보', data.disease || '–'], ['추출시약', data.extReagent || '–'], ['증폭시약', data.ampReagent || '–']);
  if (topic === 'reagent') {
    overview.push(
      ['추출시약 반복', data.extRepeat != null && data.extRepeat !== '' ? `${data.extRepeat}회` : '–'],
      ['증폭시약 반복', data.ampRepeat != null && data.ampRepeat !== '' ? `${data.ampRepeat}회` : '–'],
      ['평가물질', data.materialType || '–'],
      ['양성/음성 개수', `양성 ${data.posCount ?? '–'}개 / 음성 ${data.negCount ?? '–'}개`],
      ['평가기준', data.criteria || '–'],
    );
  }
  B.push({ t: 'table', small: true, head: ['항목', '내용'], rows: overview });
  if (topic !== 'reagent') B.push({ t: 'p', text: `평가물질정보: ${data.material || '–'}` });
  const criteriaHasQual = topic === 'reagent' && (data.criteria === '정성평가' || data.criteria === '정성+정량평가');
  const criteriaHasQuant = topic === 'reagent' && (data.criteria === '정량평가' || data.criteria === '정성+정량평가');
  if (criteriaHasQual) {
    B.push({ t: 'p', text: `정성평가(일치성) — 양성 ${data.posMatch ?? '–'}/${data.posTotal ?? '–'}, 음성 ${data.negMatch ?? '–'}/${data.negTotal ?? '–'}` });
  }
  B.push({ t: 'h', text: `${n++}. 첨부 계획서` });
  B.push({ t: 'p', text: data.planFileName ? `첨부: ${data.planFileName}` : '첨부된 계획서 없음' });
  if (data.edsSummary) {
    B.push({ t: 'h', text: `${n++}. 유전자증폭(eds) 결과 요약` });
    const head = ['시료', '표적', '반복', '양성', 'Ct 평균'];
    const rows = data.edsSummary.map((r) => [r.sample, r.target, String(r.n), String(r.pos), r.mean != null ? r.mean.toFixed(2) : '–']);
    B.push({ t: 'table', small: true, head, rows: rows.length ? rows : [head.map(() => '')] });
  }
  if (data.edsWells?.length) {
    const tagLabel = WELL_TAG_LABEL[topic] || {};
    const forceMethod = criteriaHasQuant && data.quantMethod ? data.quantMethod.toLowerCase() : undefined;
    const comparisons = compareGroups(data.edsWells, data.wellTags, tagLabel, data.cvThreshold ?? 5, forceMethod);
    if (comparisons.length) {
      B.push({ t: 'h', text: `${n++}. 신규/기존 비교(비교군 2개: CV%, 3개 이상: ANOVA — 지정 시 그 방법 사용)` });
      const head = ['표적', '방법', '구분', '웰 수', 'Ct 평균', 'CV%', '판정'];
      const rows = comparisons.flatMap((c) => c.groups.map((g, i) => [
        i === 0 ? c.target : '', i === 0 ? c.method : '', g.label, String(g.n), g.mean.toFixed(2), g.cv.toFixed(2),
        i === 0 ? (c.pass ? '적합' : '부적합') : '',
      ]));
      B.push({ t: 'table', small: true, head, rows });
      for (const c of comparisons) B.push({ t: 'p', small: true, text: `· ${c.target}: ${c.detail}` });
    }
  }
  B.push({ t: 'h', text: `${n++}. 평가 의견` });
  B.push({ t: 'p', text: data.opinion || '–' });
  B.push({ t: 'p', text: `판정: ${data.verdict || '–'}` });
  return B;
}

export { renderPages, buildHwpx };
