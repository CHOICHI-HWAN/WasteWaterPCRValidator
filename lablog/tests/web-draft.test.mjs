// 브라우저용 초안 생성기(web/draft.js) 검증 — server/tests/draft.rs 와 같은 시나리오.
// 실행: TZ=Asia/Seoul node --test tests/web-draft.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draft, validateSources, splitClauses, normalizeClause, sampleRefs, findMeasurements } from '../web/draft.js';

const ev = (id, kind, time, text, origin = 'typed') => ({
  id, experiment_id: 'exp', kind, text, text_origin: origin, measurement: null,
  captured_at: `2026-11-24T${time}:00+09:00`, received_at: `2026-11-24T${time}:05+09:00`, author: '연구자', file: null, retracted_at: null,
});
const experiment = (purpose) => ({ id: 'exp', title: '핵산 추출', purpose, status: 'active' });
const planExample = () => [
  ev('e1', 'photo', '09:10', '시약명 및 Lot 번호 촬영'),
  ev('e2', 'voice', '10:20', '오늘 12개 샘플 진행했고 3번 샘플은 양이 좀 적었어.', 'stt'),
  ev('e3', 'photo', '11:30', '측정값 3.2 ng/µL', 'ocr'),
  ev('e4', 'memo', '14:00', '3번은 내일 다시 확인'),
];
const section = (c, key) => c.sections.find((s) => s.key === key) ?? assert.fail(`섹션 ${key} 없음`);

test('기획안 예시 시나리오', () => {
  assert.equal(new Date('2026-11-24T00:00:00Z').getTimezoneOffset(), -540, 'TZ=Asia/Seoul 로 실행하세요');
  const c = draft(experiment('검체 핵산 추출 및 정량'), planExample());
  assert.equal(section(c, 'subjects').sentences[0].text, '총 12개 검체를 대상으로 실험을 진행함.');
  assert.deepEqual(section(c, 'subjects').sentences[0].sources, ['e2']);
  assert.deepEqual(section(c, 'anomalies').sentences.map((s) => s.text), ['3번 샘플은 양이 좀 적었음.']);
  assert.equal(section(c, 'followups').sentences[0].text, '3번은 내일(11/25) 다시 확인.');
  assert.equal(c.measurements.length, 1);
  assert.deepEqual([c.measurements[0].value, c.measurements[0].unit, c.measurements[0].sample, c.measurements[0].origin], ['3.2', 'ng/µL', null, 'ocr']);
  const q = c.questions.map((x) => x.text);
  assert.ok(q.includes('3.2 ng/µL는 어느 검체의 측정값인가요? (11:30 기록)'), q.join('\n'));
  assert.ok(q.includes('검체 3번의 확보량(부피·농도)을 별도로 기록하셨나요?'));
  assert.ok(q.some((t) => t.includes('자동 인식')));
});

test('모든 AI 문장은 근거가 있고 검증을 통과', () => {
  const events = planExample();
  const c = draft(experiment('목적'), events);
  for (const s of c.sections.flatMap((x) => x.sentences)) if (s.origin === 'ai') assert.ok(s.sources.length, s.text);
  validateSources(c, events);
});

test('근거 없는/다른 실험 근거 문장 거부', () => {
  const events = planExample();
  const c = draft(experiment('목적'), events);
  c.sections[0].sentences.push({ text: '지어낸 문장', sources: [], origin: 'ai' });
  assert.throws(() => validateSources(c, events));
  c.sections[0].sentences.pop();
  c.sections[0].sentences.push({ text: '다른 실험', sources: ['zzz'], origin: 'researcher' });
  assert.throws(() => validateSources(c, events));
});

test('목적 누락·설명 없는 사진은 질문', () => {
  const c = draft(experiment(null), [ev('p', 'photo', '09:00', null)]);
  const q = c.questions.map((x) => x.text);
  assert.ok(q.some((t) => t.includes('검사 목적')));
  assert.ok(q.some((t) => t.startsWith('09:00 사진의 내용')));
});

test('철회된 기록 제외', () => {
  const events = planExample();
  events[1].retracted_at = '2026-11-24T15:00:00Z';
  const c = draft(experiment('목적'), events);
  assert.ok(c.sections.every((s) => s.key !== 'subjects'));
  assert.ok(c.sections.flatMap((s) => s.sentences).every((s) => !s.sources.includes('e2')));
});

test('구조화 측정값과 검체 귀속', () => {
  const m = ev('m1', 'measurement', '12:00', null);
  m.measurement = { value: 15.4, unit: 'ng/µL', sample: '5', instrument: 'Qubit' };
  const memo = ev('m2', 'memo', '12:05', '검체 7 4.1 ng/ul, 8번은 2.2 ng/uL');
  const c = draft(experiment('목적'), [m, memo]);
  assert.deepEqual(c.measurements.map((r) => [r.value, r.unit, r.sample]), [['15.4', 'ng/µL', '5'], ['4.1', 'ng/µL', '7'], ['2.2', 'ng/µL', '8']]);
  assert.ok(c.questions.every((q) => !q.text.includes('어느 검체')));
});

test('반복 횟수는 검체 참조가 아님', () => {
  assert.deepEqual(sampleRefs('2번 원심분리함'), []);
  assert.deepEqual(sampleRefs('3번 반복 측정'), []);
  assert.equal(sampleRefs('3번은 양이 적음')[0].id, '3');
  assert.equal(sampleRefs('검체 #04 확인')[0].id, '4');
});

test('실험 조건은 측정값이 아님', () => {
  assert.deepEqual(findMeasurements('95°C에서 5분 가열, 12000 rpm 원심분리'), []);
  assert.equal(findMeasurements('Ct 값 28 Ct, 단편 350 bp').length, 2);
});

test('Dynamic Workflow Engine 맥락이 검사 개요에 반영됨', () => {
  const context = {
    disease_name: '에볼라바이러스병', test_method_name: '유전자검출검사',
    sop_title: '에볼라바이러스병 유전자검출검사 SOP (가상 예시)', sop_revision: '1.0',
    reagent_product_name: 'RealStar Filovirus Screen RT-PCR Kit (가상 예시)', reagent_lot_no: 'LOT-2026-01',
    reagent_lot_expiry: '2027-01-01', equipment_name: '실시간 PCR 장비 (가상 예시)',
  };
  const c = draft(experiment('에볼라 유전자검출검사'), [ev('e1', 'memo', '09:00', '검사 시작')], context);
  const overview = section(c, 'overview').sentences.map((s) => s.text);
  assert.ok(overview.includes('대상 감염병: 에볼라바이러스병'), overview.join('\n'));
  assert.ok(overview.includes('적용 검사방법: 유전자검출검사'));
  assert.ok(overview.some((t) => t.includes('적용 SOP') && t.includes('개정 1.0')));
  assert.ok(overview.some((t) => t.includes('사용 시약') && t.includes('LOT-2026-01')));
  assert.ok(overview.includes('사용 장비: 실시간 PCR 장비 (가상 예시)'));

  const withoutContext = draft(experiment('목적'), [ev('e1', 'memo', '09:00', '검사 시작')]);
  assert.ok(withoutContext.questions.some((q) => q.text.includes('검사 등록 정보를 확인')));
});

test('문장 정리는 의미를 유지', () => {
  assert.deepEqual(splitClauses('오늘 12개 샘플 진행했고 3번 샘플은 양이 좀 적었어.'), ['오늘 12개 샘플 진행함', '3번 샘플은 양이 좀 적었음']);
  assert.equal(normalizeClause('내일 다시 확인해'), '내일 다시 확인해');
  assert.equal(normalizeClause('버퍼 교체됐어'), '버퍼 교체됨');
});
