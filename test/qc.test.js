// 내부정도관리 보고서 모델·비교 통계 시험
import assert from 'node:assert/strict';
import { buildReagentModel, buildPersonnelModel, buildEquipmentModel, buildMasterPlanModel, compareGroups, MASTER_CATEGORIES } from '../public/qc-report.js';

const texts = (m) => m.filter((b) => b.t === 'h').map((b) => b.text);
const kvOf = (m) => Object.fromEntries(m.find((b) => b.t === 'kv').rows);

// 시약: 개요 → 2~5번 표, 머리표 항목, 비어 있으면 빈칸
const r = buildReagentModel({ author: '김작성', date: '2026-12-12', timing: '신규 도입', method: '핵산증폭시약 비교시험(Parallel Test)', materialType: '표준물질', criteria: '정성+정량평가', qualPosRate: 100, qualNegRate: 100, quantMethod: 'CV', quantCv: 5, qcrExtOld: [['A', 'L1', '2027-01-01']], qcrExtNew: [], qcrAmpOld: [], qcrAmpNew: [] });
assert.deepEqual(texts(r), ['1. 개요', '2. 추출시약 - 기존', '3. 추출시약 - 신규', '4. 증폭시약 - 기존', '5. 증폭시약 - 신규']);
assert.equal(r[0].t, 'title'); assert.equal(r[1].t, 'approval'); assert.equal(r[1].compact, true);
let kv = kvOf(r); assert.equal(kv['작성자'], '김작성'); assert.equal(kv['평가물질'], '표준물질');
assert.ok(kv['정성평가'].includes('100%')); assert.ok(kv['정량평가(변이계수(CV))'].includes('5%'));
const tbl = r.filter((b) => b.t === 'table'); assert.equal(tbl.length, 4); assert.deepEqual(tbl[0].rows, [['A', 'L1', '2027-01-01']]); assert.deepEqual(tbl[1].rows, [['', '', '']]); // 빈 표는 빈 행 1줄
kv = kvOf(buildReagentModel({})); assert.equal(kv['작성자'], ''); assert.equal(kv['평가기준'], ''); // "–" 대신 빈칸

// 인력: 이름은 넣지 않고 칸만
const p = buildPersonnelModel({ existingMain: 2, existingSub: 1, newMain: 0, newSub: 3, material: '양성검체' });
assert.deepEqual(texts(p), ['1. 개요', '2. 기존 인력', '3. 신규 인력']); assert.equal(kvOf(p)['평가물질'], '양성검체');
assert.deepEqual(p.filter((b) => b.t === 'table')[0].rows, [['기존', '주실험자', '2', ''], ['기존', '대체자', '1', '']]);

// 장비
const e = buildEquipmentModel({ existing: ['7500', ' '], new: ['CFX96'] });
assert.deepEqual(texts(e), ['1. 개요', '2. 기존장비', '3. 신규장비']);
assert.deepEqual(e.filter((b) => b.t === 'table').map((t) => t.rows), [[['7500']], [['CFX96']]]);

// 전체 계획서
assert.equal(MASTER_CATEGORIES.length, 3);
const mp = buildMasterPlanModel({ cats: {} });
const mpt = buildMasterPlanModel({ cats: { personnel: [['신규', '연1회', 'x', 'y', 'z', 'w']] }, notes: { personnel: '메모' } }).find((b) => b.t === 'table');
assert.equal(mpt.head[2], '평가주기');
assert.deepEqual(mpt.rows, [['검사인력', '신규', '연1회', 'x', 'y', 'z', 'w'], ['비고', '메모', '', '', '', '', '']]);
assert.ok(mp.some((b) => b.t === 'approval' && b.compact));
assert.deepEqual(mp.find((b) => b.t === 'kv').rows.map((r) => r[0]), ['부서', '재개정일', '감염병명', '검사방법']);
assert.ok(mp.every((b) => b.t !== 'p' || !/–/.test(b.text))); // 빈 값을 대시로 채우지 않음
assert.equal(mp.find((b) => b.t === 'kv' && b.wide).rows[0][0], '관련문서');

// 비교 통계
const wells = (tag, cts) => cts.map((ct, i) => ({ well: `${tag}${i}`, targets: { G: { ct, detected: true } } }));
const tags = {}; const all = [...wells('a', [20.0, 20.1, 19.9]), ...wells('b', [20.1, 20.0, 20.2])]; all.forEach((w) => { tags[w.well] = w.well[0]; });
let res = compareGroups(all, tags, { a: '기존', b: '신규' }, 5);
assert.equal(res.length, 1); assert.equal(res[0].method, 'CV%'); assert.equal(res[0].pass, true);
res = compareGroups(all, tags, { a: '기존', b: '신규' }, 0.1); assert.equal(res[0].pass, false); // 허용치 아래면 부적합
// 3군 → ANOVA, 군이 하나뿐이면 결과 없음
const three = [...all, ...wells('c', [25, 25.1, 24.9])]; three.forEach((w) => { tags[w.well] = w.well[0]; });
res = compareGroups(three, tags, {}, 5); assert.equal(res[0].method, 'ANOVA'); assert.equal(res[0].pass, false); // 군간 큰 차이
assert.equal(compareGroups(wells('a', [20, 21]), { a0: 'a', a1: 'a' }, {}, 5).length, 0);
// 미검출 웰은 제외
const nd = [{ well: 'a0', targets: { G: { ct: 40, detected: false } } }, ...wells('b', [20, 20.1])]; res = compareGroups(nd, { a0: 'a', b0: 'b', b1: 'b' }, {}, 5); assert.equal(res.length, 0);
console.log('qc tests passed');

// 계획서 HWPX 불러오기(표 → 데이터)
{
  const { extractTables, masterPlanFromTables } = await import('../public/qc-import.js');
  const cell = (t) => `<hp:tc><hp:subList><hp:p><hp:run><hp:t>${t}</hp:t></hp:run></hp:p></hp:subList></hp:tc>`;
  const tbl = (rows) => `<hp:tbl>${rows.map((r) => `<hp:tr>${r.map(cell).join('')}</hp:tr>`).join('')}</hp:tbl>`;
  const xml = tbl([['부서', 'A팀', '재개정일', '2026-12-01'], ['감염병명', '코로나 &amp; 독감', '검사방법', 'PCR']]) +
    tbl([['관리대상', '관리시점', '평가주기', '평가물질', '평가방법', '결과 판정기준', '부적합시 조치사항'], ['검사인력', '신규', '연1회', 'x', 'y', 'z', 'w'], ['비고', '메모', '', '', '', '', ''], ['', '연1회', '', '', '', '', ''], ['시약', 'Lot 변경', '', '', '', '', '']]) +
    tbl([['항목', '값'], ['관련문서', '지침']]);
  const d = masterPlanFromTables(extractTables(xml));
  assert.equal(d.dept, 'A팀'); assert.equal(d.date, '2026-12-01'); assert.equal(d.disease, '코로나 & 독감'); assert.equal(d.testMethod, 'PCR'); assert.equal(d.relatedDocs, '지침');
  assert.deepEqual(d.cats.personnel, [['신규', '연1회', 'x', 'y', 'z', 'w'], ['연1회', '', '', '', '', '']]);
  assert.equal(d.notes.personnel, '메모');
  assert.deepEqual(d.cats.reagent, [['Lot 변경', '', '', '', '', '']]);
  assert.equal(masterPlanFromTables(extractTables('<x/>')), null);
  console.log('qc import tests passed');
}
