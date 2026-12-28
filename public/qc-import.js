// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내보낸(또는 한글에서 고쳐 저장한) 내부정도관리 계획서 HWPX를 읽어서 입력 화면용 데이터로 되돌린다.
// 표의 글자만 읽는다(라벨 이름으로 값을 찾음) — 파일에 따로 숨겨 둔 데이터는 쓰지 않으므로 한글에서 저장했어도 읽힌다.

// 표 → 글자 배열 [표][행][칸]. DOM 없이 정규식으로 읽어 Node 테스트도 가능(중첩 표는 지원하지 않음).
export function extractTables(sectionXml) {
  const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const tables = [];
  for (const t of String(sectionXml).matchAll(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/g)) {
    const rows = [];
    for (const r of t[0].matchAll(/<hp:tr\b[\s\S]*?<\/hp:tr>/g)) {
      const cells = [];
      for (const c of r[0].matchAll(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)) {
        const paras = [...c[0].matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)].map((p) => [...p[0].matchAll(/<hp:t\b[^>]*>([\s\S]*?)<\/hp:t>/g)].map((x) => dec(x[1].replace(/<[^>]+>/g, ''))).join(''));
        cells.push(paras.join('\n').trim());
      }
      rows.push(cells);
    }
    tables.push(rows);
  }
  return tables;
}

const KV = { 부서: 'dept', 재개정일: 'date', 작성일: 'date', 감염병명: 'disease', 검사방법: 'testMethod', 검사법명: 'testMethod', 관련문서: 'relatedDocs', 작성자: 'author' };
const CATS = { 검사인력: 'personnel', 인력: 'personnel', 장비: 'equipment', 시약: 'reagent' };

// 표 목록 → 계획서 입력 데이터(collectData()와 같은 모양). 알아본 항목이 하나도 없으면 null.
export function masterPlanFromTables(tables) {
  const data = { cats: { personnel: [], equipment: [], reagent: [] }, notes: {} };
  let found = 0;
  for (const rows of tables) {
    const head = rows[0] ?? [];
    if (head[0] === '관리대상') {
      const hasCycle = head.includes('평가주기'); // 예전 파일(평가주기 없음)도 읽는다
      let cur = null;
      for (const r of rows.slice(1)) {
        if (CATS[r[0]]) cur = CATS[r[0]];
        if (r[0] === '비고') { if (cur && r[1]) data.notes[cur] = r[1]; continue; }
        const vals = r.slice(1, hasCycle ? 7 : 6);
        while (vals.length < (hasCycle ? 6 : 5)) vals.push('');
        if (!hasCycle) vals.splice(1, 0, '');
        if (cur && vals.some((v) => v)) { data.cats[cur].push(vals); found++; }
      }
      continue;
    }
    for (const r of rows) {
      for (let i = 0; i + 1 < r.length; i++) {
        const key = KV[r[i]];
        if (key && key !== 'author' && !(r[i] in CATS) && data[key] === undefined) { data[key] = r[i + 1]; found++; }
      }
    }
  }
  return found ? data : null;
}

export async function parseMasterPlanHwpx(buffer, JSZipLib) {
  const zip = await JSZipLib.loadAsync(buffer);
  const names = Object.keys(zip.files).filter((n) => /(^|\/)Contents\/section\d+\.xml$/i.test(n)).sort();
  if (!names.length) throw new Error('HWPX 파일이 아니에요. (Contents/section0.xml을 찾지 못했어요)');
  const tables = [];
  for (const n of names) tables.push(...extractTables(await zip.files[n].async('string')));
  const data = masterPlanFromTables(tables);
  if (!data) throw new Error('이 앱이 만든 내부정도관리 계획서 형식을 찾지 못했어요. (감염병명·검사방법 칸이나 관리대상 표가 없어요)');
  return data;
}
