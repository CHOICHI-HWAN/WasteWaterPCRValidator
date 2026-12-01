// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 실험일지 리비전을 이 사이트(wwpcr.web.app)의 공용 결과서 서식(title/approval/h/kv/table 블록,
// template.hwpx 기반 HWPX)으로 만든다. 모델·렌더러 자체는 /eds-report.js를 그대로 가져다 쓴다
// (LabLog은 /lablog/ 하위 경로로 같은 사이트에서 서비스되므로 상대경로로 바로 참조 가능).
import { renderPages, buildHwpx } from '../eds-report.js';

const pad = (n) => String(n).padStart(2, '0');
const local = (ts) => {
  const d = new Date(ts);
  if (!ts || Number.isNaN(d.getTime())) return ts || '—';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
const KIND = { photo: '사진', voice: '음성 메모', memo: '메모', measurement: '측정값', file: '파일' };
const ORIGIN_LABEL = { structured: '직접 입력', typed: '메모', stt: '음성 인식', ocr: 'OCR' };

export function buildReportModel({ exp, rev, events, audit, context }) {
  const index = new Map(events.map((e, i) => [e.id, i + 1]));
  const refs = (sources) => {
    const nums = [...new Set(sources.map((s) => index.get(s)).filter(Boolean))].sort((a, b) => a - b);
    return nums.length ? `[${nums.map((n) => `E${n}`).join(', ')}]` : '';
  };
  const c = rev.content;
  const B = [];
  B.push({ t: 'title', text: `실험일지 — ${c.title}` });
  B.push({ t: 'approval', roles: ['실무자', '중간관리자', '관리자'] });
  B.push({ t: 'p', small: true, center: true, text: `검사 ID: ${exp.id}  ·  생성: LabLog AI  ·  ${local(Date.now())}` });

  B.push({ t: 'h', text: '1. 검사 정보' });
  const kv = [
    ['검사명', c.title], ['시작', local(exp.started_at)],
    ['감염병', context?.disease_name], ['검사방법', context?.test_method_name], ['SOP', context?.sop_title],
    ['시약', context?.reagent_product_name], ['시약 Lot', context?.reagent_lot_no], ['장비', context?.equipment_name],
    ['문서 상태', `${rev.status === 'final' ? '확정' : '초안(검토 전)'} · 리비전 v${rev.version}`],
    rev.signed_by ? ['확정(서명)', `${rev.signed_by} · ${local(rev.signed_at)}`] : null,
    ['저장 위치', '기기 전용 모드(이 기기의 브라우저)'],
  ].filter((r) => r && r[1]);
  B.push({ t: 'kv', rows: kv });

  B.push({ t: 'h', text: '2. 실험일지' });
  for (const s of c.sections) {
    B.push({ t: 'sub', text: s.heading });
    for (const st of s.sentences) B.push({ t: 'p', text: `${st.origin === 'ai' ? '◇' : '◆'} ${st.text} ${refs(st.sources)}` });
  }

  if (c.measurements.length) {
    B.push({ t: 'h', text: '3. 측정값 표' });
    B.push({
      t: 'table', head: ['시각', '검체', '값', '단위', '출처', '근거'],
      rows: c.measurements.map((m) => [m.time, m.sample || '확인 필요', String(m.value), m.unit, ORIGIN_LABEL[m.origin] || m.origin, refs([m.source])]),
    });
  }

  if (c.questions.length) {
    B.push({ t: 'h', text: rev.status === 'final' ? '4. 확정 시점 미해결 확인 사항' : '4. 연구자 확인 필요' });
    B.push({ t: 'table', head: ['확인 사항', '근거'], rows: c.questions.map((q) => [q.text, refs(q.sources)]) });
  }

  B.push({ t: 'h', text: '5. 원본 기록 목록' });
  B.push({
    t: 'table', small: true, head: ['번호', '입력 시각', '유형', '작성자', '원본 SHA-256'],
    rows: events.map((e, i) => [`E${i + 1}`, local(e.captured_at), KIND[e.kind] || '파일', e.author, (e.file?.sha256 || e.sha256 || '—').slice(0, 16)]),
  });

  B.push({ t: 'p', small: true, text: `리비전 내용 SHA-256: ${rev.content_sha256}` });
  B.push({ t: 'p', small: true, text: `감사 로그 해시 체인 검증: ${audit.intact ? '정상' : '불일치 — 확인 필요'}` });
  B.push({ t: 'p', small: true, text: '이 문서는 LabLog AI가 원본 기록으로부터 생성했습니다. AI 문장(◇)은 연구자의 검토를 거쳐야 하며 원본 기록을 대체하지 않습니다.' });
  return B;
}

export { renderPages, buildHwpx };
