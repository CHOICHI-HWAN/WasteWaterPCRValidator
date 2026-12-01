// 실험일지 초안 생성기 — server/src/draft.rs 의 브라우저 이식본(기기 전용 모드용).
// 두 구현은 같은 입력에 같은 결과를 내야 한다(tests/web-draft.test.mjs, server/tests/draft.rs).
//
// 원칙: 기록되지 않은 사실을 만들지 않는다 · 모든 문장은 근거 기록 ID를 가진다 ·
//       정보가 부족하면 추측하지 않고 질문한다 · 문체만 정리하고 내용은 바꾸지 않는다.

const KIND_LABEL = { photo: '사진', voice: '음성 메모', memo: '메모', measurement: '측정값', file: '파일' };

const CLAUSE_SPLIT = /[.!?。\n]+/;
const CONNECTIVE = /(했|었|았|였)고\s+/g;
const DECIMAL = /(\d)\.(\d)/g;
const SAMPLE_COUNT = /(\d+)\s*(?:개|건)\s*(?:의\s*)?(?:샘플|검체|시료)|(?:샘플|검체|시료)\s*(\d+)\s*(?:개|건)/g;
// "N번"은 반복 횟수와 구분하기 위해 뒤에 검체 명사나 조사가 올 때만 검체 참조로 인정
const SAMPLE_REF = /(?:샘플|검체|시료|sample)\s*#?\s*(\d+)|(\d+)\s*번\s*(?:샘플|검체|시료|튜브|웰|은|는|이|가|의|을|를|도|만)|#(\d+)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])S-?(\d+)(?![\p{L}\p{N}_])/giu;
// 분석 측정값 단위(농도·수율·길이 등). 온도·시간 같은 실험 조건 단위는 제외
const MEASUREMENT = /(\d+(?:\.\d+)?)\s*(ng\/(?:µ|μ|u)l|pg\/(?:µ|μ|u)l|(?:µ|μ|u)g\/ml|ng\/ml|mg\/ml|(?:µ|μ|u)g\/(?:µ|μ|u)l|nm(?:ol)?|pm|(?:µ|μ|u)m|ng|(?:µ|μ|u)g|bp|kb|ct|rin)(?:$|[^A-Za-z/])/giu;

const ANOMALY_WORDS = ['적었', '적음', '적다', '부족', '낮았', '낮음', '높았', '높음', '오류', '에러', '실패', '이상', '오염',
  '문제', '특이', '다름', '달랐', '변경', '누락', '깨짐', '흘림', '버블', '기포', '침전', '탁함', '주의'];
const FOLLOWUP_WORDS = ['내일', '다음', '다시', '재확인', '재측정', '재실험', '확인 필요', '확인할', '추가 확인', '예정', '해야'];
const QUANTITY_WORDS = ['양', '부피', '농도', '수율'];

const ENDINGS = [
  [/했(?:어요|어|다|음)?$/u, '함'],
  [/었(?:어요|어|다)?$/u, '었음'],
  [/았(?:어요|어|다)?$/u, '았음'],
  [/였(?:어요|어|다)?$/u, '였음'],
  [/됐(?:어요|어|다)?$/u, '됨'],
  [/(\S)이야$/u, '$1임'],
];

/** 구어체 과거형 어미를 기록체로 정리한다. 현재·미래형은 의미가 바뀔 수 있어 손대지 않는다. */
export function normalizeClause(s) {
  let out = s.trim().replace(/[,;~]+$/u, '').trim();
  for (const [re, rep] of ENDINGS) {
    if (re.test(out)) { out = out.replace(re, rep); break; }
  }
  return out;
}

export function splitClauses(text) {
  const protectedText = text.replace(DECIMAL, '$1\u001f$2');
  return protectedText
    .split(CLAUSE_SPLIT)
    .flatMap((sentence) => sentence.replace(CONNECTIVE, '$1\u001e').split('\u001e'))
    .map((c) => normalizeClause(c.replaceAll('\u001f', '.')))
    .filter((c) => c.length > 0);
}

export function sampleRefs(clause) {
  return [...clause.matchAll(SAMPLE_REF)].map((m) => {
    const raw = m[1] ?? m[2] ?? m[3] ?? m[4];
    const trimmed = raw.replace(/^0+/, '');
    return { id: trimmed || '0', pos: m.index };
  });
}

function canonicalUnit(u) {
  const lower = u.toLowerCase().replace(/[μu]/g, 'µ');
  const map = {
    'ng/µl': 'ng/µL', 'pg/µl': 'pg/µL', 'µg/ml': 'µg/mL', 'ng/ml': 'ng/mL', 'mg/ml': 'mg/mL', 'µg/µl': 'µg/µL',
    nm: 'nM', nmol: 'nM', pm: 'pM', 'µm': 'µM', ct: 'Ct', rin: 'RIN',
  };
  return map[lower] ?? lower;
}

export function findMeasurements(clause) {
  const refs = sampleRefs(clause);
  return [...clause.matchAll(MEASUREMENT)].map((m) => {
    const pos = m.index;
    const before = refs.filter((r) => r.pos < pos);
    const ref = before.length ? before.reduce((a, b) => (b.pos > a.pos ? b : a)) : (refs.length === 1 ? refs[0] : null);
    return { value: m[1], unit: canonicalUnit(m[2]), sample: ref ? ref.id : null };
  });
}

const containsAny = (s, words) => words.some((w) => s.includes(w));
const fmtNum = (v) => String(v);
const dedup = (arr) => [...new Set(arr)];

function hhmm(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "내일", "모레"에 기록 시점 기준의 실제 날짜를 덧붙인다(기기 시간대 기준). */
function annotateRelativeDates(text, capturedAt) {
  const base = new Date(capturedAt);
  if (Number.isNaN(base.getTime())) return text;
  let out = text;
  for (const [word, days] of [['모레', 2], ['내일', 1]]) {
    if (out.includes(word) && !out.includes(`${word}(`)) {
      const d = new Date(base);
      d.setDate(d.getDate() + days);
      out = out.replace(word, `${word}(${d.getMonth() + 1}/${d.getDate()})`);
    }
  }
  return out;
}

export const INTERPRETER_NAME = 'rule-based-ko-v1 (browser)';

/**
 * @param context WorkflowContext | null — Dynamic Workflow Engine이 연결한 감염병/검사방법/SOP/시약
 *   (server/src/models.rs의 WorkflowContext와 같은 모양: disease_name, test_method_name, sop_title,
 *   sop_revision, reagent_product_name, reagent_lot_no, reagent_lot_expiry, equipment_name)
 * @returns NotebookContent { title, sections, measurements, questions }
 */
export function draft(exp, events, context = null) {
  const evs = events.filter((e) => !e.retracted_at)
    .sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at) || String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')));
  const allIds = evs.map((e) => e.id);
  const ai = (text, sources) => ({ text, sources, origin: 'ai' });
  const researcher = (text) => ({ text, sources: [], origin: 'researcher' });
  const questions = [];

  const clauses = [];
  for (const ev of evs) {
    if (ev.text) for (const c of splitClauses(ev.text)) clauses.push({ ev, text: c });
  }

  // ── 검사 개요 (Dynamic Workflow Engine이 연결한 감염병/검사방법/SOP/시약)
  const overview = [researcher(`검사명: ${exp.title}`)];
  const purpose = (exp.purpose || '').trim();
  if (purpose) overview.push(researcher(`검사 목적: ${purpose}`));
  else questions.push(['검사 목적이 기록되지 않았습니다. 목적을 입력해 주세요.', []]);
  if (context) {
    if (context.disease_name) overview.push(researcher(`대상 감염병: ${context.disease_name}`));
    if (context.test_method_name) overview.push(researcher(`적용 검사방법: ${context.test_method_name}`));
    if (context.sop_title) overview.push(researcher(`적용 SOP: ${context.sop_title}${context.sop_revision ? ` (개정 ${context.sop_revision})` : ''}`));
    if (context.reagent_product_name) {
      const lot = context.reagent_lot_no || '미지정';
      const expiry = context.reagent_lot_expiry ? `, 유효기간 ${context.reagent_lot_expiry}` : '';
      overview.push(researcher(`사용 시약: ${context.reagent_product_name} (Lot ${lot}${expiry})`));
    }
    if (context.equipment_name) overview.push(researcher(`사용 장비: ${context.equipment_name}`));
  } else {
    questions.push(['감염병·검사방법이 연결되지 않은 검사입니다. 검사 등록 정보를 확인해 주세요.', []]);
  }
  if (evs.length) {
    const counts = new Map();
    for (const e of evs) { const l = KIND_LABEL[e.kind] || '파일'; counts.set(l, (counts.get(l) || 0) + 1); }
    const breakdown = [...counts.keys()].sort().map((k) => `${k} ${counts.get(k)}`).join(', ');
    overview.push(ai(`기록 시간 ${hhmm(evs[0].captured_at)} ~ ${hhmm(evs[evs.length - 1].captured_at)}, 총 ${evs.length}건의 원본 기록(${breakdown})을 바탕으로 작성함.`, allIds));
  } else {
    questions.push(['이 실험에는 아직 원본 기록이 없습니다.', []]);
  }

  // ── 실험 대상
  const countsSeen = new Map();
  for (const c of clauses) {
    for (const m of c.text.matchAll(SAMPLE_COUNT)) {
      const n = m[1] ?? m[2];
      if (!countsSeen.has(n)) countsSeen.set(n, []);
      countsSeen.get(n).push(c.ev.id);
    }
  }
  const countKeys = [...countsSeen.keys()].sort();
  const subjects = countKeys.map((n) => ai(`총 ${n}개 검체를 대상으로 실험을 진행함.`, dedup(countsSeen.get(n))));
  if (countKeys.length > 1) {
    questions.push([`검체 수가 기록마다 다릅니다(${countKeys.map((n) => `${n}개`).join(', ')}). 실제 진행한 검체 수를 확인해 주세요.`,
      countKeys.flatMap((n) => countsSeen.get(n))]);
  }

  // ── 측정 결과
  const rows = [];
  for (const ev of evs) {
    const m = ev.measurement;
    if (m && m.value != null) {
      rows.push({ value: fmtNum(m.value), unit: m.unit || '', sample: (m.sample && m.sample.trim()) ? m.sample : null,
        time: hhmm(ev.captured_at), source: ev.id, origin: 'structured' });
    }
  }
  for (const c of clauses) {
    for (const m of findMeasurements(c.text)) {
      rows.push({ value: m.value, unit: m.unit, sample: m.sample, time: hhmm(c.ev.captured_at), source: c.ev.id, origin: c.ev.text_origin || 'typed' });
    }
  }
  const results = [];
  for (const r of rows) {
    const via = r.origin === 'ocr' ? ' (OCR 인식값, 원본 사진과 대조 필요)' : r.origin === 'stt' ? ' (음성 인식값, 원본 음성과 대조 필요)' : '';
    if (r.sample) {
      results.push(ai(`검체 ${r.sample}번: ${r.value} ${r.unit} (${r.time})${via}.`, [r.source]));
    } else {
      results.push(ai(`${r.value} ${r.unit} 측정값이 기록됨(${r.time}). 해당 측정값의 검체번호는 확인이 필요함${via}.`, [r.source]));
      questions.push([`${r.value} ${r.unit}는 어느 검체의 측정값인가요? (${r.time} 기록)`, [r.source]]);
    }
  }
  const measured = new Set(rows.map((r) => r.sample).filter(Boolean));

  // ── 특이사항 / 후속 조치
  const anomalies = [];
  const followups = [];
  for (const c of clauses) {
    if (containsAny(c.text, ANOMALY_WORDS) && !containsAny(c.text, FOLLOWUP_WORDS)) {
      anomalies.push(ai(`${c.text}.`, [c.ev.id]));
      if (containsAny(c.text, QUANTITY_WORDS)) {
        for (const r of sampleRefs(c.text)) {
          if (!measured.has(r.id)) questions.push([`검체 ${r.id}번의 확보량(부피·농도)을 별도로 기록하셨나요?`, [c.ev.id]]);
        }
      }
    } else if (containsAny(c.text, FOLLOWUP_WORDS)) {
      followups.push(ai(`${annotateRelativeDates(c.text, c.ev.captured_at)}.`, [c.ev.id]));
    }
  }

  // ── 실험 경과
  const progress = [];
  for (const ev of evs) {
    const time = hhmm(ev.captured_at);
    const label = KIND_LABEL[ev.kind] || '파일';
    let body;
    if (ev.text && ev.text.trim()) {
      const joined = splitClauses(ev.text).join(', ');
      body = ev.text_origin === 'stt' ? `${joined} (음성 인식, 검토 필요)` : ev.text_origin === 'ocr' ? `${joined} (OCR, 검토 필요)` : joined;
    } else if (ev.measurement) {
      const m = ev.measurement;
      body = `${m.instrument ? `${m.instrument} ` : ''}${m.value != null ? fmtNum(m.value) : '?'} ${m.unit || ''}${m.sample ? ` (검체 ${m.sample})` : ''}`;
    } else {
      if (['photo', 'voice', 'file'].includes(ev.kind)) {
        questions.push([`${time} ${label}의 내용을 한 줄로 설명해 주세요(예: 시약명·Lot, 장비 화면).`, [ev.id]]);
      }
      body = '내용 설명 없음';
    }
    progress.push(ai(`${time} [${label}] ${body}`, [ev.id]));
  }
  const auto = evs.filter((e) => e.text_origin && e.text_origin !== 'typed');
  if (auto.length) questions.push(['자동 인식(음성·OCR)된 내용이 포함되어 있습니다. 원본과 대조해 주세요.', auto.map((e) => e.id)]);

  const sections = [{ key: 'overview', heading: '실험 개요', sentences: overview }];
  for (const [key, heading, sentences] of [
    ['subjects', '실험 대상', subjects], ['progress', '실험 경과', progress], ['results', '측정 결과', results],
    ['anomalies', '특이사항', anomalies], ['followups', '후속 조치', followups],
  ]) {
    if (sentences.length) sections.push({ key, heading, sentences });
  }

  const seen = new Set();
  const qs = questions
    .filter(([t]) => (seen.has(t) ? false : (seen.add(t), true)))
    .map(([text, sources], i) => ({ id: `q${i + 1}`, text, sources: dedup(sources) }));

  return { title: exp.title, sections, measurements: rows, questions: qs };
}

/** 근거 없는 AI 문장, 이 실험에 없는 근거 ID를 막는다(server: validate_sources). */
export function validateSources(content, events) {
  const ids = new Set(events.map((e) => e.id));
  for (const s of content.sections.flatMap((x) => x.sentences)) {
    for (const src of s.sources) if (!ids.has(src)) throw new Error(`문장 '${s.text}'의 근거 기록(${src})이 이 실험에 없습니다`);
    if (s.origin === 'ai' && !s.sources.length) throw new Error(`AI 문장 '${s.text}'에 근거 기록이 없습니다`);
    if (!['ai', 'researcher'].includes(s.origin)) throw new Error(`알 수 없는 문장 출처: ${s.origin}`);
  }
}
