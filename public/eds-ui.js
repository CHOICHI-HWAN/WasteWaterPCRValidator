// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 7500 Fast 결과(.eds) 보기 화면: 요약 · 플레이트 · 증폭 곡선 · 결과표 · 시료×검출기 요약
import { readEds, summarize, applyThresholds } from './eds.js';
import { parseBiorad } from './biorad.js';
import { buildModel, renderPages, buildHwpx } from './eds-report.js';
import { VERSION, APP_INFO } from './version.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 임계값·베이스라인 직접 수정 잠금. 평문 비밀번호는 코드에 두지 않고 SHA-256 해시만 비교한다(완전한 보안은 아니고, 실수로 값을 건드리는 걸 막는 용도).
const THR_LOCK_HASH = '462b01670e50875a9df97c18e87cd367dbe7fbd6f32783be20883747e37d5af6';
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const PALETTE = ['#2f80ed', '#e08e0b', '#c0362c', '#12804a', '#8a4bd5', '#0e8fa0', '#d6336c', '#5f6b73'];
const f2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '' : v.toFixed(2));
const key = (r) => `${r.idx}|${r.target}`;
const dt = (ms) => (ms ? new Date(ms).toLocaleString('ko-KR', { hour12: false }) : '–');
const dur = (a, b) => { if (!a || !b || b < a) return ''; const m = Math.round((b - a) / 60000); return `${Math.floor(m / 60)}시간 ${m % 60}분`; };

export function initEds({ $, saveBlob }) {
  let data = null, fileName = '';
  const S = { ymin: null, ymax: null, sel: new Set(), hidden: new Set(), sig: 'drn', log: false, only: false, q: '', tgt: '', view: 'wide', val: 'ct', flt: {}, sortCol: null, sortDir: 'asc', thr: {}, base: {}, user: new Set(), locked: true };
  const thrOf = (d) => (S.thr[d.name] ?? d.threshold);
  const fmtT = (v) => (v === null || v === undefined ? '–' : v < 100 ? String(+v.toPrecision(4)) : Math.round(v).toLocaleString('en-US'));
  // 검출기(형광) 색: 사용자가 고른 색(이 브라우저에 저장, 이름 기준)이 있으면 그걸, 없으면 기본 팔레트를 쓴다.
  let userColors = {};
  try { userColors = JSON.parse(localStorage.getItem('wwpcr.edsColors') || '{}'); } catch { /* 저장 불가 */ }
  const col = (t) => (/^#[0-9a-f]{6}$/i.test(userColors[t] || '') ? userColors[t] : PALETTE[Math.max(0, data.detectors.findIndex((d) => d.name === t)) % PALETTE.length]);

  // ---------- 파일 읽기 ----------
  async function load(fileOrList) {
    const msg = $('edsMsg');
    const list = Array.from(fileOrList instanceof File ? [fileOrList] : fileOrList ?? []);
    const file = list[0];
    msg.className = 'note'; msg.textContent = '읽는 중…';
    try {
      if (!file) throw new Error('파일을 고르지 않았어요.');
      if (list.some((f) => /\.csv$/i.test(f.name))) {
        // Bio-Rad CFX 내보내기(CSV) — 구축 중. 여러 파일(Cq 결과 + 증폭 곡선)을 한 번에 받는다.
        const csvs = list.filter((f) => /\.csv$/i.test(f.name));
        data = parseBiorad(await Promise.all(csvs.map(async (f) => ({ name: f.name, text: await f.text() }))));
        fileName = csvs[0].name;
      } else {
        if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패');
        data = await readEds(await file.arrayBuffer(), JSZip);
        fileName = file.name;
      } S.sel.clear(); S.hidden.clear(); S.q = ''; S.tgt = ''; S.thr = {}; S.base = {}; S.user = new Set(); S.flt = {}; S.sortCol = null; S.locked = true;
      msg.textContent = `${list.length > 1 ? `${list.length}개 파일` : file.name} · ${(list.reduce((a, f) => a + f.size, 0) / 1024).toFixed(0)} KB${data.source === 'biorad-csv' ? ' (Bio-Rad · 구축 중 — 실제 파일로 확인되지 않았어요)' : ''} — 이 컴퓨터의 브라우저 안에서만 읽었어요 (서버로 올라가지 않아요).`;
      $('edsBody').hidden = false; renderAll();
    } catch (e) { data = null; $('edsBody').hidden = true; msg.className = 'pberr'; msg.textContent = e.message || String(e); console.error(e.stack); }
  }
  // 상단 선택: ABI 7500 Fast ↔ Bio-Rad CFX(구축 중). 파일 종류(.eds / .csv)는 올린 파일로 자동 판별한다.
  const setKind = (k) => {
    document.querySelectorAll('#edsKind button').forEach((b) => b.classList.toggle('on', b.dataset.k === k));
    $('edsBioNote').hidden = k !== 'bio';
    const t = $('edsDrop').querySelector('b'); if (t) t.textContent = k === 'bio' ? 'CSV 파일들을 끌어다 놓거나 눌러서 선택 (여러 개 가능)' : '.eds 파일을 끌어다 놓거나 눌러서 선택';
    $('edsSample').style.display = k === 'bio' ? 'none' : '';
    const h = $('edsDrop').closest('section').querySelector('.chead h2'); if (h) h.innerHTML = k === 'bio' ? '🧫 Bio-Rad CFX 결과 보기 <span class="tag opt">.csv · 구축중</span>' : '🧫 7500 Fast 결과 보기 <span class="tag opt">.eds</span>';
    const hint = $('edsDrop').closest('section').querySelector('.chead .hint'); if (hint) hint.innerHTML = k === 'bio' ? 'CFX에서 내보낸 <b>CSV</b>를 열어 플레이트 · 증폭 곡선 · Cq 결과를 볼 수 있어요.' : 'Applied Biosystems 7500 Fast에서 저장한 <b>.eds</b> 파일을 열어 플레이트 · 증폭 곡선 · Ct 결과를 바로 볼 수 있어요.';
  };
  document.querySelectorAll('#edsKind button').forEach((b) => b.addEventListener('click', () => setKind(b.dataset.k)));
  const input = $('edsFile'), drop = $('edsDrop');
  input.addEventListener('change', () => { if (input.files.length) load(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer?.files; if (f?.length) load(f); });

  // ---------- 요약 ----------
  function renderInfo() {
    const i = data.info, p = data.protocol;
    const row = (k, v) => (v ? `<div><span>${k}</span><b>${esc(v)}</b></div>` : '');
    // 실험 이름 · 설명 · 실험 종류는 장비가 "Untitled"처럼 비워 둔 채로 저장하는 경우가 많아, 여기서 직접 고쳐 쓸 수 있게 한다
    // (보고서·HWPX 파일 이름에도 바로 반영된다 — baseName()이 이 값을 그대로 쓴다)
    const editRow = (k, field, ph) => `<div><span>${k}</span><input class="edsinfo-edit" data-info="${field}" value="${esc(i[field] || '')}" placeholder="${esc(ph)}" title="고쳐 쓰면 보고서·파일 이름에도 반영돼요"></div>`;
    $('edsInfo').innerHTML = '<div class="edsgrid">' + editRow('실험 이름', 'name', 'Untitled') + editRow('설명', 'description', '(없음)') + editRow('실험 종류', 'type', '(없음)') + row('장비', i.instrument === 'sds7500fast' ? 'Applied Biosystems 7500 Fast' : i.instrument) +
      row('실행자', i.operator) + row('상태', i.state === 'COMPLETE' ? '완료 (COMPLETE)' : i.state) + row('시작', dt(i.start)) + row('종료', dt(i.end) + (dur(i.start, i.end) ? ` (${dur(i.start, i.end)})` : '')) +
      row('반응 부피', p.volume ? `${p.volume} µL` : '') + row('플레이트', `${i.rows} × ${i.cols} (${i.rows * i.cols}웰)`) + row('웰 · 검출기 결과', `${new Set(data.reads.map((r) => r.idx)).size}웰 · ${data.reads.length}건`) + '</div>';
    if (data.diag) $('edsInfo').insertAdjacentHTML('beforeend', `<details class="note" style="margin-top:8px"><summary>🩺 파일 진단 (염료·검출기가 이상할 때 이 내용을 보내 주세요)</summary><pre style="white-space:pre-wrap;font-size:12px;user-select:all">${esc(data.diag)}</pre></details>`);
    const steps = p.stages.map((s) => `<div class="stg"><b>${s.flag === 'PRE_CYCLING' ? '사전 변성' : s.flag === 'CYCLING' ? '증폭' : s.flag === 'HOLD' ? '유지' : esc(s.flag)}</b> ×${s.reps}<br>` + s.steps.map((t) => `${t.temp} °C · ${t.hold >= 60 && t.hold % 60 === 0 ? t.hold / 60 + ' 분' : t.hold + ' 초'}${t.collect ? ' 📷' : ''}`).join('<br>') + '</div>').join('');
    $('edsProto').innerHTML = steps ? `<div class="edsstages">${steps}</div><p class="note" style="margin:6px 0 0">📷 = 형광 측정(데이터 수집) 단계${p.cover ? ` · 뚜껑 ${p.cover} °C` : ''}</p>` : '';
    const cnt = (n) => { const rs = data.reads.filter((r) => r.target === n); return [rs.length, rs.filter((r) => r.detected).length]; };
    const th = (x, tip) => `<th title="${esc(tip)}">${x}</th>`;
    $('edsDets').innerHTML = `<p class="note" style="margin:0 0 8px;display:flex;align-items:center;gap:8px">` +
      `<span>${S.locked ? '🔒 임계값·베이스라인 직접 수정은 잠겨 있어요' : '🔓 임계값·베이스라인을 직접 수정할 수 있어요'}</span>` +
      `<button id="edsThrLockBtn" type="button" class="linkbtn">${S.locked ? '잠금 해제' : '다시 잠그기'}</button></p>` +
      '<table class="drt edsdet"><thead><tr>' + th('표시', '행을 누르면 증폭 곡선에서 숨기거나 보여요') + th('표적유전자', 'Target(Detector): 증폭하려는 유전자 · 프라이머/프로브 세트의 이름') + th('형광 다이', 'Reporter: 프로브 5′ 끝의 형광 물질 (FAM, JOE, CY5 …)') + th('소광체', 'Quencher: 프로브가 온전할 때 형광을 눌러 두는 물질 (None = 장비 설정에 지정하지 않음)') +
      th('장비 임계값', '장비 소프트웨어가 Ct 계산에 쓴 임계값 (ΔRn 기준)') + th('사용할 임계값 ✎', '직접 입력하면 이 값으로 Ct를 다시 계산해요. 비우면 장비 값으로 돌아가요. 🔒 잠겨 있으면 수정할 수 없어요.') + th('방식', 'Auto = 장비가 자동 계산, Manual = 사용자가 직접 지정') + th('베이스라인 ✎', 'Baseline: 증폭 전 배경 신호를 구하는 사이클 범위(시작–끝). 바꾸면 원시 Rn부터 ΔRn·Ct를 다시 계산해요. 비우면 장비 값으로 돌아가요. 🔒 잠겨 있으면 수정할 수 없어요.') + th('웰 수', '이 검출기의 결과 건수') + th('검출', 'Ct가 정해진 건수 (나머지는 Undetermined)') + '</tr></thead><tbody>' +
      data.detectors.map((d) => { const [n, k] = cnt(d.name), u = S.user.has(d.name), bv = S.base[d.name]; return `<tr data-det="${esc(d.name)}" class="${S.hidden.has(d.name) ? 'off' : ''}"><td><button type="button" class="dyecolor" data-color="${esc(d.name)}" style="background:${col(d.name)}" title="이 형광(검출기)의 색 고르기" aria-label="${esc(d.name)} 색 고르기"></button> ${S.hidden.has(d.name) ? '숨김' : '표시'}</td><td style="font-weight:800">${esc(d.name)}</td><td>${esc(d.reporter)}</td><td>${esc(d.quencher)}</td><td>${fmtT(d.threshold)}</td><td><input class="flt thr${u ? ' user' : ''}" data-thr="${esc(d.name)}" inputmode="decimal" value="${S.thr[d.name] !== undefined ? S.thr[d.name] : ''}" placeholder="${fmtT(d.threshold)}" title="임계값을 직접 입력 (Enter 또는 칸 밖을 누르면 적용)"${S.locked ? ' disabled' : ''}>${u ? ' <span class="und">직접 지정</span>' : ''}</td><td>${d.autoCt === null ? '–' : d.autoCt ? 'Auto' : 'Manual'}</td><td><input class="flt base" data-base="${esc(d.name)}" inputmode="numeric" value="${bv ? `${bv[0]}-${bv[1]}` : ''}" placeholder="${d.baseStart === null ? '–' : `${d.baseStart}-${d.baseStop}`}" title="예: 3-15 (시작-끝 사이클). Enter 또는 칸 밖을 누르면 적용" style="width:70px"${S.locked ? ' disabled' : ''}></td><td>${n}</td><td>${k}</td></tr>`; }).join('') + '</tbody></table>' +
      (S.user.size ? `<p class="note" style="margin:6px 0 0">⚠ 직접 지정한 임계값·베이스라인으로 <b>이 화면에서 Ct를 다시 계산</b>했어요 (ΔRn을 로그 선형 보간). 장비 소프트웨어와 방법이 달라 같은 값이어도 0.1~0.5 사이클 정도 차이가 날 수 있어요. <button id="edsThrReset" type="button" class="linkbtn"${S.locked ? ' disabled' : ''}>모두 장비 값으로 되돌리기</button></p>` : '');
  }

  // ---------- 플레이트 ----------
  function renderPlate() {
    const { rows, cols } = data.info, byIdx = new Map(), layout = new Map(data.layout);
    for (const r of data.reads) (byIdx.get(r.idx) ?? byIdx.set(r.idx, []).get(r.idx)).push(r);
    const sc = new Map(data.samples.map((s) => [s.name, s.color]));
    let h = '<table class="edsplate"><thead><tr><th data-all title="전체 선택"></th>' + Array.from({ length: cols }, (_, c) => `<th data-c="${c}" title="${c + 1}열 선택">${c + 1}</th>`).join('') + '</tr></thead><tbody>';
    for (let r = 0; r < rows; r++) {
      h += `<tr><th data-r="${r}" title="${String.fromCharCode(65 + r)}행 선택">${String.fromCharCode(65 + r)}</th>`;
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c, rs = byIdx.get(idx), smp = rs?.[0]?.sample ?? layout.get(idx);
        if (!smp) { h += `<td class="e" data-r="${r}" data-c="${c}"></td>`; continue; }
        const on = rs?.some((x) => S.sel.has(key(x)));
        const dots = (rs ?? []).map((x) => `<i class="${x.detected ? '' : 'nd'}" style="--c:${col(x.target)}" title="${esc(x.target)}"></i>`).join('');
        h += `<td data-idx="${idx}" data-r="${r}" data-c="${c}" class="${on ? 'sel' : ''}" style="--s:${sc.get(smp) ?? '#9aa5ab'}" title="${wellName(idx, cols)} · ${esc(smp)}"><span class="sn">${esc(smp)}</span><span class="dots">${dots}</span></td>`;
      }
      h += '</tr>';
    }
    $('edsPlate').innerHTML = h + '</tbody></table>';
    $('edsLegend').innerHTML = data.samples.map((s) => `<span class="lg"><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('') + '<span class="lg"><i class="dot"></i>검출</span><span class="lg"><i class="dot nd"></i>미검출 (Undetermined)</span>';
  }
  const wellName = (idx, cols) => String.fromCharCode(65 + Math.floor(idx / cols)) + ((idx % cols) + 1);

  // ---------- 증폭 곡선 ----------
  function visibleReads() { return data.reads.filter((r) => !S.hidden.has(r.target) && (!S.only || !S.sel.size || S.sel.has(key(r)))); }
  function plotSvg() {
    const W = 780, H = 440, L = 70, R = 20, T = 34, B = 56, pw = W - L - R, ph = H - T - B, sig = S.sig, ys = (r) => r[sig];
    const rs = visibleReads().filter((r) => ys(r).length);
    const N = data.cycles || 40;
    let lo = Infinity, hi = -Infinity;
    for (const r of rs) for (const v of ys(r)) { if (S.log && v <= 0) continue; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    let y0, y1, ticks = [];
    if (S.log) {
      const a = S.ymin !== null && S.ymin > 0 ? S.ymin : lo, b = S.ymax !== null && S.ymax > 0 ? S.ymax : hi;
      y0 = Math.floor(Math.log10(Math.max(a, 1e-3))); y1 = Math.ceil(Math.log10(Math.max(b, 1)));
      if (y1 <= y0) y1 = y0 + 1;
      for (let k = y0; k <= y1; k++) ticks.push(k);
    } else {
      let a = S.ymin ?? Math.min(lo, 0), b = S.ymax ?? hi; if (b <= a) b = a + 1;
      const span = b - a, step = 10 ** Math.floor(Math.log10(span / 5)), m = [1, 2, 2.5, 5, 10].find((q) => span / (q * step) <= 6) * step;
      y0 = S.ymin ?? Math.floor(a / m) * m; y1 = S.ymax ?? Math.ceil(b / m) * m; if (y1 <= y0) y1 = y0 + m;
      for (let v = Math.ceil(y0 / m) * m; v <= y1 + m / 1e6; v += m) ticks.push(v);
    }
    const X = (c) => L + ((c - 1) / (N - 1)) * pw;
    const Y = (v) => { const t = S.log ? (Math.log10(Math.max(v, 10 ** y0)) - y0) / (y1 - y0) : (v - y0) / (y1 - y0); return T + (1 - t) * ph; };
    const fmt = (v) => (S.log ? (v >= 0 && v <= 4 ? String(10 ** v) : `10^${v}`) : Math.abs(v) >= 1000 ? (v / 1000).toLocaleString('en-US') + 'k' : String(+v.toPrecision(4)));
    let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="'Noto Sans KR','Malgun Gothic',Arial,sans-serif" role="img" aria-label="Amplification plot"><rect width="${W}" height="${H}" fill="#fff"/>`;
    s += `<text x="${W / 2}" y="20" font-size="14" font-weight="700" text-anchor="middle" fill="#14313b">Amplification plot (${sig === 'drn' ? 'ΔRn' : 'Rn'} vs Cycle${S.log ? ', log' : ''})</text>`;
    for (const v of ticks) s += `<line x1="${L}" y1="${Y(S.log ? 10 ** v : v).toFixed(1)}" x2="${W - R}" y2="${Y(S.log ? 10 ** v : v).toFixed(1)}" stroke="#e3eaee"/><text x="${L - 8}" y="${(Y(S.log ? 10 ** v : v) + 4).toFixed(1)}" font-size="11" text-anchor="end" fill="#3a5560">${fmt(v)}</text>`;
    for (let c = 1; c <= N; c += c === 1 ? 4 : 5) s += `<line x1="${X(c).toFixed(1)}" y1="${T}" x2="${X(c).toFixed(1)}" y2="${T + ph}" stroke="#eef2f4"/><text x="${X(c).toFixed(1)}" y="${T + ph + 17}" font-size="11" text-anchor="middle" fill="#3a5560">${c}</text>`;
    s += `<rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="none" stroke="#9db4bd"/><defs><clipPath id="edsclip"><rect x="${L}" y="${T}" width="${pw}" height="${ph}"/></clipPath></defs><g clip-path="url(#edsclip)">`;
    // 임계값 (ΔRn 에서만 의미가 있다)
    if (sig === 'drn') for (const d of data.detectors) if (!S.hidden.has(d.name) && thrOf(d) !== null && rs.some((r) => r.target === d.name)) s += `<line x1="${L}" y1="${Y(thrOf(d)).toFixed(1)}" x2="${W - R}" y2="${Y(thrOf(d)).toFixed(1)}" stroke="${col(d.name)}" stroke-dasharray="6 4" stroke-opacity=".8"/>`;
    const anySel = S.sel.size > 0, draw = (r, bold) => {
      const pts = ys(r).map((v, i) => `${X(i + 1).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
      return `<polyline points="${pts}" fill="none" stroke="${col(r.target)}" stroke-width="${bold ? 2.6 : 1.4}" stroke-opacity="${anySel && !bold ? 0.28 : 0.95}" stroke-linejoin="round"/>`;
    };
    for (const r of rs) if (!(anySel && S.sel.has(key(r)))) s += draw(r, false);
    for (const r of rs) if (anySel && S.sel.has(key(r))) s += draw(r, true);
    if (sig === 'drn') for (const r of rs) if (r.detected && (!anySel || S.sel.has(key(r)))) { const d = data.detectors.find((x) => x.name === r.target); if (d && thrOf(d) !== null) s += `<circle cx="${X(r.ct).toFixed(1)}" cy="${Y(thrOf(d)).toFixed(1)}" r="3.4" fill="#fff" stroke="${col(r.target)}" stroke-width="1.8"/>`; }
    s += '</g>';
    s += `<text x="${L + pw / 2}" y="${H - 12}" font-size="12" text-anchor="middle" fill="#14313b">Cycle</text><text transform="translate(16 ${T + ph / 2}) rotate(-90)" font-size="12" text-anchor="middle" fill="#14313b">${sig === 'drn' ? 'ΔRn' : 'Rn'}</text>`;
    s += data.detectors.map((d, i) => `<g transform="translate(${L + 8 + i * 92} ${T + 14})" font-size="11" fill="#3a5560" opacity="${S.hidden.has(d.name) ? 0.3 : 1}"><line x1="0" x2="18" y1="0" y2="0" stroke="${col(d.name)}" stroke-width="2.6"/><text x="23" y="3.5">${esc(d.name)}</text></g>`).join('');
    return { svg: s + '</svg>', geo: { L, R, T, B, W, H, pw, ph, N, X, Y, rs } };
  }
  let geo = null;
  function renderPlot() {
    const o = plotSvg(); geo = o.geo; $('edsPlot').innerHTML = o.svg;
    const svg = $('edsPlot').querySelector('svg'), tip = $('edsTip');
    svg.addEventListener('mousemove', (e) => {
      const b = svg.getBoundingClientRect(), k = geo.W / b.width, mx = (e.clientX - b.left) * k, my = (e.clientY - b.top) * k;
      if (mx < geo.L || mx > geo.W - geo.R || my < geo.T || my > geo.T + geo.ph) { tip.hidden = true; return; }
      const c = Math.max(1, Math.min(geo.N, Math.round(1 + ((mx - geo.L) / geo.pw) * (geo.N - 1))));
      let best = null, bd = 1e9;
      for (const r of geo.rs) { const v = r[S.sig][c - 1]; if (v === undefined) continue; const d = Math.abs(geo.Y(v) - my); if (d < bd) { bd = d; best = { r, v }; } }
      if (!best || bd > 40) { tip.hidden = true; return; }
      const { r, v } = best;
      tip.innerHTML = `<b>${r.well}</b> · ${esc(r.sample)} · ${esc(r.target)}<br>Cycle ${c} · ${S.sig === 'drn' ? 'ΔRn' : 'Rn'} ${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}<br>Ct ${r.detected ? f2(r.ct) : 'Undetermined'}`;
      tip.hidden = false; tip.style.left = Math.min(e.clientX - b.left + 14, b.width - 190) + 'px'; tip.style.top = (e.clientY - b.top + 14) + 'px';
    });
    svg.addEventListener('mouseleave', () => { tip.hidden = true; });
    svg.addEventListener('click', () => { /* 곡선 클릭은 툴팁으로 대체 */ });
  }

  // ---------- 결과표 ----------
  function visibleTable() {
    const q = S.q.trim().toLowerCase();
    return data.reads.filter((r) => (!S.tgt || r.target === S.tgt) && (!q || `${r.well} ${r.sample} ${r.target}`.toLowerCase().includes(q)));
  }
  // 결과표 모델: { head: [{html,text}], rows: [{keys:[...], cells:[{html,text}]}] } — 화면과 CSV가 같은 모델을 쓴다
  const cell = (html, text = html, n = null) => ({ html, text: String(text ?? ''), n: Number.isFinite(n) ? n : null });
  const valOf = (r) => {
    const v = S.val === 'mean' ? r.ctMean : S.val === 'sd' ? r.ctSd : r.ct;
    if (!r.detected) return cell('<span class="und">Undetermined</span>', 'Undetermined');
    return v === null || v === undefined ? cell('', '') : cell(f2(v), v, v);
  };
  function tableModel() {
    const rs = visibleTable();
    if (S.view === 'list') {
      const head = ['Well', 'Sample', 'Target', 'Reporter', 'Task', 'Ct', 'Ct Mean', 'Ct SD'].map((x) => cell(x));
      return { head, rows: rs.map((r) => {
        const rep = data.detectors.find((d) => d.name === r.target)?.reporter ?? '';
        return { keys: [key(r)], cells: [cell(r.well), cell(esc(r.sample), r.sample), cell(`<i class="ld" style="background:${col(r.target)}"></i>${esc(r.target)}`, r.target), cell(esc(rep), rep), cell(esc(r.task), r.task),
          r.detected ? cell(f2(r.ct), r.ct, r.ct) : cell('<span class="und">Undetermined</span>', 'Undetermined'), cell(r.detected ? f2(r.ctMean) : '', r.detected ? r.ctMean : '', r.detected ? r.ctMean : null), cell(r.detected ? f2(r.ctSd) : '', r.detected ? r.ctSd : '', r.detected ? r.ctSd : null)] };
      }) };
    }
    // 웰 × 표적: 표적을 열로
    const tg = data.detectors.map((d) => d.name).filter((n) => rs.some((r) => r.target === n));
    const head = [cell('Well'), cell('Sample'), ...tg.map((n) => { const d = data.detectors.find((x) => x.name === n); return cell(`<i class="ld" style="background:${col(n)}"></i>${esc(n)}<small class="rep">${esc(d?.reporter ?? '')}</small>`, n); })];
    const byWell = new Map();
    for (const r of rs) (byWell.get(r.idx) ?? byWell.set(r.idx, []).get(r.idx)).push(r);
    const rows = [...byWell.entries()].sort((x, y) => x[0] - y[0]).map(([, g]) => ({ keys: g.map(key), cells: [cell(g[0].well), cell(esc(g[0].sample), g[0].sample), ...tg.map((n) => { const r = g.find((x) => x.target === n); return r ? valOf(r) : cell('', ''); })] }));
    return { head, rows };
  }
  // 열 필터: 글자 포함, 숫자 열은 >30  <=20  =17.06  20-30 같은 식도 허용. 정렬: 숫자는 숫자로, 글자는 자연 순서로, 빈 칸은 맨 뒤
  const numTest = (s) => {
    const m = /^(>=|<=|>|<|=)?\s*(-?\d+(?:\.\d+)?)$/.exec(s), r = /^(-?\d+(?:\.\d+)?)\s*[-~]\s*(-?\d+(?:\.\d+)?)$/.exec(s);
    if (r) { const a = Math.min(+r[1], +r[2]), b = Math.max(+r[1], +r[2]); return (n) => n >= a && n <= b; }
    if (!m) return null;
    const v = +m[2]; return { '>': (n) => n > v, '<': (n) => n < v, '>=': (n) => n >= v, '<=': (n) => n <= v, '=': (n) => n === v, undefined: (n) => n === v }[m[1]];
  };
  function applyColumnOps(m) {
    const idx = (k) => m.head.findIndex((h) => h.text === k);
    let rows = m.rows;
    for (const [k, q0] of Object.entries(S.flt)) {
      const i = idx(k), q = q0.trim().toLowerCase(); if (i < 0 || !q) continue;
      const nt = numTest(q);
      rows = rows.filter((r) => { const c = r.cells[i]; return nt && c.n !== null ? nt(c.n) : c.text.toLowerCase().includes(q); });
    }
    const si = S.sortCol === null ? -1 : idx(S.sortCol);
    if (si >= 0) {
      const dir = S.sortDir === 'desc' ? -1 : 1;
      rows = rows.slice().sort((a, b) => {
        const x = a.cells[si], y = b.cells[si], ex = x.text === '', ey = y.text === '';
        if (ex !== ey) return ex ? 1 : -1;
        if (x.n !== null && y.n !== null) return (x.n - y.n) * dir;
        if ((x.n === null) !== (y.n === null)) return x.n === null ? 1 : -1; // Undetermined 는 숫자 뒤
        return x.text.localeCompare(y.text, 'en', { numeric: true }) * dir;
      });
    }
    return { head: m.head, rows };
  }
  function renderTable() {
    const m = applyColumnOps(tableModel()), on = (keys) => keys.some((k) => S.sel.has(k));
    const act = document.activeElement?.dataset?.flt, caret = act !== undefined ? document.activeElement.selectionStart : null;
    const ctl = (h) => `<span class="srt" data-sort="${esc(h.text)}" title="눌러서 정렬 (오름 → 내림 → 해제)">${h.html}<b class="arw">${S.sortCol === h.text ? (S.sortDir === 'desc' ? '▼' : '▲') : '⇅'}</b></span>`;
    const flt = (h) => `<input class="flt" data-flt="${esc(h.text)}" value="${esc(S.flt[h.text] ?? '')}" placeholder="필터" title="글자 포함 · 숫자 열은 >30, <=20, 20-30 도 돼요">`;
    const dk = (keys) => `data-k="${keys.join(';')}"`;
    if (!S.tr) {
      $('edsTable').innerHTML = '<table class="drt edsres"><thead><tr>' + m.head.map((c) => `<th>${ctl(c)}</th>`).join('') + '</tr><tr class="fr">' + m.head.map((c) => `<th>${flt(c)}</th>`).join('') + '</tr></thead><tbody>' +
        m.rows.map((r) => `<tr ${dk(r.keys)} class="${on(r.keys) ? 'key' : ''}">` + r.cells.map((c) => `<td>${c.html}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
    } else {
      $('edsTable').innerHTML = '<table class="drt edsres edstr"><tbody>' + m.head.map((h, i) => `<tr><th>${ctl(h)}${flt(h)}</th>` + m.rows.map((r) => `<td ${dk(r.keys)} class="${on(r.keys) ? 'sel' : ''}">${r.cells[i].html}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
    }
    $('edsCount').textContent = S.view === 'list' ? `${m.rows.length} / ${data.reads.length}건` : `${m.rows.length}웰`;
    if (act !== undefined) { const el = [...$('edsTable').querySelectorAll('input[data-flt]')].find((x) => x.dataset.flt === act); if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch {} } }
    $('edsFltClear').hidden = !Object.values(S.flt).some((v) => v.trim()) && S.sortCol === null;
    $('edsVal').disabled = S.view === 'list';
  }
  // ---- 시료 × 검출기 요약: 읽기 전용 스프레드시트 (드래그 선택 · Ctrl+C / 복사 버튼으로 탭 구분 텍스트 복사) ----
  const colName = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  let sheet = null, sel = null, sdrag = null;
  function sheetModel() {
    const sm = summarize(data), tg = data.detectors.map((d) => d.name).filter((n) => sm.some((x) => x.target === n));
    const samples = data.samples.map((s) => s.name).filter((n) => sm.some((x) => x.sample === n));
    const head1 = ['Sample'], head2 = [''];
    for (const n of tg) head1.push(n, '', ''), head2.push('AVERAGE', 'STDEV.S', '검출 of 반복');
    const rows = samples.map((s) => {
      const cells = [{ v: s, text: s, f: null }];
      for (const n of tg) {
        const x = sm.find((o) => o.sample === s && o.target === n);
        const rs = data.reads.filter((r) => r.sample === s && r.target === n && r.detected), v = rs.map((r) => r.ct), wells = (x?.wells ?? []).join(', ');
        if (!x) { cells.push({ v: null, text: '' }, { v: null, text: '' }, { v: null, text: '' }); continue; }
        const mean = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null, sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1)) : null;
        const list = v.map((c) => f2(c)).join(', ');
        cells.push(
          { v: mean, text: mean === null ? 'ND' : f2(mean), num: mean !== null, f: mean === null ? `=AVERAGE()  → 검출된 반복이 없어요 (Undetermined)  · 웰 ${wells}` : `=AVERAGE(${list})  = ${mean.toFixed(4)}  · 웰 ${wells}` },
          { v: sd, text: sd === null ? '' : f2(sd), num: sd !== null, f: sd === null ? '=STDEV.S()  → 검출된 반복이 2개 미만이라 계산할 수 없어요' : `=STDEV.S(${list})  = ${sd.toFixed(4)}` },
          { v: null, text: `${x.pos} of ${x.n}`, f: `=COUNT(${list})  → 검출 ${x.pos}개 / 반복 ${x.n}개  · 웰 ${wells}` });
      }
      return cells;
    });
    return { head1, head2, rows, tg };
  }
  function renderPivot() {
    sheet = sheetModel(); const m = sheet, ncol = m.head1.length;
    let h = '<table class="sheet"><thead><tr><th class="corner"></th>' + Array.from({ length: ncol }, (_, i) => `<th class="ch">${colName(i)}</th>`).join('') + '</tr>';
    h += '<tr><th class="rh">1</th>' + m.head1.map((x, i) => (i === 0 ? '<th class="hd">Sample</th>' : (i - 1) % 3 === 0 ? `<th class="hd tgt" colspan="3">${esc(x)}</th>` : '')).join('') + '</tr>';
    h += '<tr><th class="rh">2</th>' + m.head2.map((x) => `<th class="hd sub">${esc(x)}</th>`).join('') + '</tr></thead><tbody>';
    m.rows.forEach((r, ri) => { h += `<tr><th class="rh">${ri + 3}</th>` + r.map((c, ci) => `<td data-r="${ri}" data-c="${ci}" class="${c.num ? 'n' : ci === 0 ? 'l' : c.text === 'ND' ? 'nd' : ''}">${esc(c.text)}</td>`).join('') + '</tr>'; });
    $('edsPivot').innerHTML = h + '</tbody></table>'; sel = null; $('edsSheetFx').textContent = '셀을 누르거나 드래그해 선택하세요. Ctrl+C 로 복사해 엑셀에 붙여넣을 수 있어요.';
  }
  const paintSel = () => { const q = sel && { r0: Math.min(sel.a.r, sel.b.r), r1: Math.max(sel.a.r, sel.b.r), c0: Math.min(sel.a.c, sel.b.c), c1: Math.max(sel.a.c, sel.b.c) }; $('edsPivot').querySelectorAll('td[data-r]').forEach((td) => { const r = +td.dataset.r, c = +td.dataset.c; td.classList.toggle('on', !!q && r >= q.r0 && r <= q.r1 && c >= q.c0 && c <= q.c1); }); return q; };
  const sheetCell = (e) => e.target.closest?.('td[data-r]');
  $('edsPivot').addEventListener('mousedown', (e) => {
    const td = sheetCell(e); if (!td || e.button !== 0) return; e.preventDefault();
    sdrag = true; sel = { a: { r: +td.dataset.r, c: +td.dataset.c }, b: { r: +td.dataset.r, c: +td.dataset.c } }; paintSel();
    const c = sheet.rows[sel.a.r][sel.a.c]; $('edsSheetFx').textContent = `${colName(sel.a.c)}${sel.a.r + 3}   ${c.f ?? (c.text ? c.text : '')}`;
    $('edsPivot').focus();
  });
  $('edsPivot').addEventListener('mouseover', (e) => { if (!sdrag) return; const td = sheetCell(e); if (!td) return; sel.b = { r: +td.dataset.r, c: +td.dataset.c }; const q = paintSel(); const n = (q.r1 - q.r0 + 1) * (q.c1 - q.c0 + 1); if (n > 1) $('edsSheetFx').textContent = `${colName(q.c0)}${q.r0 + 3}:${colName(q.c1)}${q.r1 + 3}  (${n}칸 선택) — Ctrl+C 로 복사`; });
  window.addEventListener('mouseup', () => { sdrag = false; });
  const sheetTsv = (all) => {
    const q = !all && sel ? { r0: Math.min(sel.a.r, sel.b.r), r1: Math.max(sel.a.r, sel.b.r), c0: Math.min(sel.a.c, sel.b.c), c1: Math.max(sel.a.c, sel.b.c) } : null;
    const v = (c) => (c.v === null || c.v === undefined ? (c.text ?? '') : typeof c.v === 'number' ? String(+c.v.toFixed(6)) : c.v);
    const rows = [];
    if (!q) { rows.push(sheet.head1.join('\t')); rows.push(sheet.head2.join('\t')); }
    sheet.rows.forEach((r, ri) => { if (q && (ri < q.r0 || ri > q.r1)) return; rows.push(r.filter((_, ci) => !q || (ci >= q.c0 && ci <= q.c1)).map(v).join('\t')); });
    return rows.join('\n');
  };
  $('edsPivot').addEventListener('copy', (e) => { if (!sheet || !sel) return; e.preventDefault(); e.clipboardData.setData('text/plain', sheetTsv(false)); });
  $('edsSheetCopy').addEventListener('click', async () => { if (!sheet) return; try { await navigator.clipboard.writeText(sheetTsv(!sel)); $('edsSheetCopy').textContent = '✅ 복사됨'; setTimeout(() => { $('edsSheetCopy').textContent = '📋 복사'; }, 1500); } catch { $('edsSheetCopy').textContent = '복사 실패'; } });
  function renderAll() { renderInfo(); renderPlate(); renderPlot(); renderTable(); renderPivot(); const d = $('edsTgt'); d.innerHTML = '<option value="">모든 검출기</option>' + data.detectors.map((x) => `<option>${esc(x.name)}</option>`).join(''); $('edsSel').textContent = ''; $('edsTitle').textContent = data.info.name; }
  function rerender() { S.user = applyThresholds(data, S.thr, S.base); renderInfo(); renderPlate(); renderPlot(); renderTable(); renderPivot(); }
  function refreshSel() { renderPlate(); renderPlot(); renderTable(); $('edsSel').textContent = S.sel.size ? `선택 ${S.sel.size}건` : ''; }

  // ---------- 상호작용 ----------
  // 플레이트 선택: 7500 소프트웨어처럼 드래그로 사각형 선택. Ctrl/Shift = 추가, 머리글 = 행/열/전체
  let drag = null;
  const cellOf = (e) => { const el = (e.target.closest?.('td[data-r]') ?? document.elementFromPoint(e.clientX, e.clientY))?.closest('td[data-r],th[data-r],th[data-c],th[data-all]'); return el; };
  const rectOf = (a, b) => ({ r0: Math.min(a.r, b.r), r1: Math.max(a.r, b.r), c0: Math.min(a.c, b.c), c1: Math.max(a.c, b.c) });
  const paintDrag = () => { const q = rectOf(drag.a, drag.b); $('edsPlate').querySelectorAll('td[data-idx]').forEach((td) => { const r = +td.dataset.r, c = +td.dataset.c; td.classList.toggle('drag', r >= q.r0 && r <= q.r1 && c >= q.c0 && c <= q.c1); }); };
  $('edsPlate').addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const el = e.target.closest('td[data-r],th[data-r],th[data-c],th[data-all]'); if (!el) return;
    e.preventDefault();
    const { rows, cols } = data.info, add = e.ctrlKey || e.metaKey || e.shiftKey;
    if (el.dataset.all !== undefined) drag = { a: { r: 0, c: 0 }, b: { r: rows - 1, c: cols - 1 }, add, hdr: true };
    else if (el.tagName === 'TH' && el.dataset.r !== undefined) drag = { a: { r: +el.dataset.r, c: 0 }, b: { r: +el.dataset.r, c: cols - 1 }, add, hdr: true };
    else if (el.tagName === 'TH') drag = { a: { r: 0, c: +el.dataset.c }, b: { r: rows - 1, c: +el.dataset.c }, add, hdr: true };
    else drag = { a: { r: +el.dataset.r, c: +el.dataset.c }, b: { r: +el.dataset.r, c: +el.dataset.c }, add, moved: false };
    paintDrag();
  });
  window.addEventListener('mousemove', (e) => {
    if (!drag || drag.hdr) return;
    const el = cellOf(e); if (!el || el.dataset.r === undefined || el.tagName === 'TH') return;
    const b = { r: +el.dataset.r, c: +el.dataset.c };
    if (b.r !== drag.b.r || b.c !== drag.b.c) { drag.b = b; drag.moved = true; paintDrag(); }
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    const q = rectOf(drag.a, drag.b), hit = data.reads.filter((r) => r.row >= q.r0 && r.row <= q.r1 && r.col >= q.c0 && r.col <= q.c1);
    const single = !drag.hdr && !drag.moved, allOn = hit.length > 0 && hit.every((r) => S.sel.has(key(r)));
    if (drag.add) hit.forEach((r) => (allOn ? S.sel.delete(key(r)) : S.sel.add(key(r))));
    else if (single && allOn && S.sel.size === hit.length) S.sel.clear();
    else { S.sel.clear(); hit.forEach((r) => S.sel.add(key(r))); }
    drag = null; refreshSel();
  });
  $('edsTable').addEventListener('click', (e) => { if (e.target.closest('input,[data-sort]')) return; const tr = e.target.closest('[data-k]'); if (!tr) return; const ks = tr.dataset.k.split(';'), all = ks.every((k) => S.sel.has(k)); ks.forEach((k) => (all ? S.sel.delete(k) : S.sel.add(k))); refreshSel(); });
  $('edsDets').addEventListener('change', (e) => {
    if (S.locked) return;
    const t = e.target.closest('input[data-thr]'), bI = e.target.closest('input[data-base]');
    if (t) {
      const s = t.value.trim().replace(/,/g, ''), v = Number(s);
      if (s === '') delete S.thr[t.dataset.thr]; else if (Number.isFinite(v) && v > 0) S.thr[t.dataset.thr] = v; else { t.value = ''; delete S.thr[t.dataset.thr]; }
      rerender(); return;
    }
    if (bI) {
      const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(bI.value);
      if (!bI.value.trim()) delete S.base[bI.dataset.base];
      else if (m) S.base[bI.dataset.base] = [Number(m[1]), Number(m[2])];
      else { bI.value = ''; delete S.base[bI.dataset.base]; }
      rerender(); return;
    }
  });
  $('edsInfo').addEventListener('change', (e) => {
    const i = e.target.closest('input[data-info]'); if (!i || !data) return;
    data.info[i.dataset.info] = i.value.trim();
  });
  // 표준 색 선택 팝업(엑셀의 "표준 색"처럼 몇 가지 색 중에서 고르고, 필요하면 직접 선택/기본색)
  const STD_COLORS = ['#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0', '#ff66cc', '#000000'];
  function setDyeColor(name, hex) {
    if (hex) userColors[name] = hex; else delete userColors[name];
    try { localStorage.setItem('wwpcr.edsColors', JSON.stringify(userColors)); } catch { /* 저장 불가 */ }
    renderAll();
  }
  function closePalette() { document.getElementById('edsPal')?.remove(); }
  function openPalette(btn) {
    closePalette();
    const name = btn.dataset.color, pal = document.createElement('div');
    pal.id = 'edsPal'; pal.setAttribute('role', 'dialog'); pal.setAttribute('aria-label', `${name} 색 고르기`);
    pal.innerHTML = `<div class="pal-t">${esc(name)} 색</div><div class="pal-g">${STD_COLORS.map((c) => `<button type="button" data-c="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`).join('')}</div>` +
      `<div class="pal-f"><button type="button" data-c="">기본색</button><label>직접 선택 <input type="color" value="${col(name)}"></label></div>`;
    document.body.appendChild(pal);
    const r = btn.getBoundingClientRect();
    pal.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pal.offsetWidth - 8))}px`;
    pal.style.top = `${Math.min(r.bottom + 6, innerHeight - pal.offsetHeight - 8)}px`;
    pal.addEventListener('click', (e) => { const c = e.target.closest('button[data-c]'); if (!c) return; closePalette(); setDyeColor(name, c.dataset.c || null); });
    pal.querySelector('input[type=color]').addEventListener('change', (e) => { closePalette(); setDyeColor(name, e.target.value); });
  }
  document.addEventListener('click', (e) => { if (!e.target.closest('#edsPal') && !e.target.closest('button.dyecolor')) closePalette(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePalette(); });
  $('edsDets').addEventListener('click', async (e) => {
    if (e.target.closest('#edsThrLockBtn')) {
      if (S.locked) {
        const pin = prompt('임계값·베이스라인 직접 수정 잠금을 해제하려면 비밀번호를 입력하세요');
        if (pin === null) return;
        if ((await sha256Hex(pin)) === THR_LOCK_HASH) S.locked = false; else alert('비밀번호가 올바르지 않아요.');
      } else S.locked = true;
      renderInfo(); return;
    }
    if (e.target.closest('#edsThrReset')) { if (S.locked) return; S.thr = {}; S.base = {}; rerender(); return; }
    const dy = e.target.closest('button.dyecolor'); if (dy) { openPalette(dy); return; }
    if (e.target.closest('input')) return;
    const b = e.target.closest('tr[data-det]'); if (!b) return; const n = b.dataset.det; S.hidden.has(n) ? S.hidden.delete(n) : S.hidden.add(n); renderInfo(); renderPlot();
  });
  $('edsSig').addEventListener('change', () => { S.sig = $('edsSig').value; renderPlot(); });
  $('edsLog').addEventListener('change', () => { S.log = $('edsLog').checked; renderPlot(); });
  $('edsOnly').addEventListener('change', () => { S.only = $('edsOnly').checked; renderPlot(); });
  const yIn = () => { const g = (id) => { const s = $(id).value.trim().replace(/,/g, ''); const v = Number(s); return s === '' || !Number.isFinite(v) ? null : v; }; S.ymin = g('edsYmin'); S.ymax = g('edsYmax'); renderPlot(); };
  $('edsYmin').addEventListener('input', yIn); $('edsYmax').addEventListener('input', yIn);
  $('edsYauto').addEventListener('click', () => { $('edsYmin').value = ''; $('edsYmax').value = ''; yIn(); });
  $('edsClearSel').addEventListener('click', () => { S.sel.clear(); refreshSel(); });
  $('edsTable').addEventListener('input', (e) => { const i = e.target.closest('input[data-flt]'); if (!i) return; S.flt[i.dataset.flt] = i.value; renderTable(); });
  $('edsTable').addEventListener('click', (e) => {
    const s = e.target.closest('[data-sort]'); if (!s) return; e.stopPropagation();
    const k = s.dataset.sort;
    if (S.sortCol !== k) { S.sortCol = k; S.sortDir = 'asc'; } else if (S.sortDir === 'asc') S.sortDir = 'desc'; else { S.sortCol = null; S.sortDir = 'asc'; }
    renderTable();
  }, true);
  $('edsFltClear').addEventListener('click', () => { S.flt = {}; S.sortCol = null; renderTable(); });
  $('edsView').addEventListener('change', () => { S.view = $('edsView').value; S.flt = {}; S.sortCol = null; renderTable(); });
  $('edsVal').addEventListener('change', () => { S.val = $('edsVal').value; renderTable(); });
  $('edsTr').addEventListener('change', () => { S.tr = $('edsTr').checked; renderTable(); });
  $('edsQ').addEventListener('input', () => { S.q = $('edsQ').value; renderTable(); });
  $('edsTgt').addEventListener('change', () => { S.tgt = $('edsTgt').value; renderTable(); });
  $('edsCsv').addEventListener('click', () => {
    if (!data) { $('edsMsg').className = 'pberr'; $('edsMsg').textContent = '먼저 .eds 파일을 열어 주세요.'; return; }
    const m = applyColumnOps(tableModel());
    let rows = [m.head.map((c) => c.text)].concat(m.rows.map((r) => r.cells.map((c) => c.text)));
    if (S.tr) rows = rows[0].map((_, i) => rows.map((r) => r[i]));
    saveBlob(new Blob(['\ufeff' + rows.map((r) => r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), (fileName.replace(/\.eds$/i, '') || '7500FAST') + '_results.csv');
  });
  $('edsPng').addEventListener('click', async () => {
    const svg = $('edsPlot').querySelector('svg'); if (!svg) { $('edsMsg').className = 'pberr'; $('edsMsg').textContent = '먼저 .eds 파일을 열어 주세요.'; return; }
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }));
    try { const img = new Image(); await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; }); const c = document.createElement('canvas'); c.width = 1560; c.height = 880; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); saveBlob(await new Promise((res) => c.toBlob(res, 'image/png')), (fileName.replace(/\.eds$/i, '') || '7500FAST') + '_amplification.png'); } finally { URL.revokeObjectURL(url); }
  });
  // ---- 보고서 (미리보기 · HWPX) ----
  async function svgToPng(svg, W = 1560) {
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const img = new Image(); await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const vb = svg.viewBox.baseVal, H = Math.round((W * vb.height) / vb.width), c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(img, 0, 0, W, H);
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      return { png: new Uint8Array(await blob.arrayBuffer()), dataUrl: c.toDataURL('image/png'), w: W, h: H };
    } finally { URL.revokeObjectURL(url); }
  }
  const baseName = () => (data?.info.name || fileName.replace(/\.eds$/i, '') || '7500FAST').replace(/[\\/:*?"<>|]/g, '_');
  async function report() {
    if (!data) throw new Error('먼저 .eds 파일을 열어 주세요');
    const svg = $('edsPlot').querySelector('svg'), images = svg ? { plot: await svgToPng(svg) } : {};
    const model = buildModel(data, { fileName, version: VERSION, program: APP_INFO.name, thr: S.thr, user: S.user, images });
    return { model, images, pages: renderPages(model, images), name: baseName() };
  }
  async function exportHwpx(nameOverride) {
    const r = await report();
    const blob = await buildHwpx(r.model, r.images, { JSZip, program: APP_INFO.name });
    saveBlob(blob, `${(nameOverride || r.name).replace(/[\\/:*?"<>|]/g, '_')}_7500FAST_결과서.hwpx`);
  }
  $('edsSample').addEventListener('click', async () => {
    try { const res = await fetch('samples/demo_7500fast.eds'); if (!res.ok) throw new Error('샘플을 불러오지 못했어요'); await load(new File([await res.blob()], 'demo_7500fast.eds')); }
    catch (e) { const m = $('edsMsg'); m.className = 'pberr'; m.textContent = e.message; }
  });
  return { load, setKind, report, exportHwpx, name: () => baseName(), has: () => !!data };
}
