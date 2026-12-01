// LabLog AI — 감염병 진단검사 스마트 실험일지
import * as db from './localdb.js';
import * as local from './localapi.js';
import { loadMasterData, testMethodsForDisease, workflowBundle, diagnosticCriteriaForDisease, regulatoryNotice } from './masterdata.js';
import { recognizeText, firstNumber } from './ocr.js';
import { speak, stopSpeaking } from './tts.js';
import { buildReportModel, renderPages, buildHwpx } from './report.js';

// 기기 전용 모드: 정적 호스팅(Firebase 등)에서는 서버 없이 이 기기에만 저장하고 초안도 기기에서 생성한다.
// 로컬에서 시험할 때는 ?mode=device
const DEVICE_ONLY = /\.(web\.app|firebaseapp\.com)$/.test(location.hostname)
  || new URLSearchParams(location.search).get('mode') === 'device';
db.setDeviceOnly(DEVICE_ONLY);

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KINDS = {
  photo: { icon: '📷', label: '사진' },
  voice: { icon: '🎤', label: '음성 메모' },
  memo: { icon: '✏️', label: '메모' },
  measurement: { icon: '🔢', label: '측정값' },
  file: { icon: '📎', label: '파일' },
};
const STATUS = { active: '진행 중', review: '검토 대기', finalized: '확정' };
const UNITS = ['ng/µL', 'ng/mL', 'µg/mL', 'pg/µL', 'nM', 'pM', 'µM', 'bp', 'kb', 'Ct', 'RIN', '%', '직접 입력'];
const QUICK_MEMOS = ['SOP대로 진행', '특이사항 없음', '재확인 필요', '시약 교체', '장비 오류 발생'];
const INBOX = 'inbox';

const state = {
  user: '',
  stt: false,
  experiments: [],
  events: [],
  current: null,
  target: null,
  pending: 0,
  failedOps: [],
  online: navigator.onLine,
  view: 'timeline',
  nb: null,
};

const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const time = (ts) => new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
const dateLabel = (ts) => new Date(ts).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
const dateTime = (ts) => (ts ? new Date(ts).toLocaleString('ko-KR', { hour12: false }) : '—');
const byTime = (a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at) || String(a.received_at).localeCompare(String(b.received_at));
const expById = (id) => state.experiments.find((e) => e.id === id);
const openExperiments = () => state.experiments.filter((e) => e.status !== 'finalized');

// ───────────────────────── 데이터 ─────────────────────────

async function refresh() {
  const [exps, evs, outbox] = await Promise.all([db.listExperiments(), db.listEvents(), db.listOutbox()]);
  state.experiments = exps.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  state.events = evs.sort(byTime);
  state.pending = outbox.filter((o) => !o.failed).length;
  state.failedOps = outbox.filter((o) => o.failed);
  if (!state.current || (state.current !== INBOX && !expById(state.current))) {
    state.current = openExperiments()[0]?.id || INBOX;
  }
  if (state.target !== INBOX && !openExperiments().some((e) => e.id === state.target)) {
    state.target = state.current !== INBOX && expById(state.current)?.status !== 'finalized' ? state.current : (openExperiments()[0]?.id || INBOX);
  }
  render();
}

let syncTimer;
function scheduleSync(delay = 300) {
  if (DEVICE_ONLY) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, delay);
}

async function runSync() {
  if (DEVICE_ONLY) { await refresh(); return { sent: 0, failed: [], online: true }; }
  const r = await db.sync(state.user);
  state.online = r.online;
  for (const f of r.failed) toast(`전송 실패: ${f.error}`);
  await refresh();
  return r;
}

// ───────────────────────── 렌더링 ─────────────────────────

function render() {
  renderSync();
  renderChips();
  renderTarget();
  document.body.classList.toggle('notebook-mode', state.view === 'notebook');
  if (state.view === 'notebook') renderNotebook();
  else renderTimeline();
}

function renderSync() {
  const el = $('#sync');
  if (DEVICE_ONLY) { el.className = 'sync ok'; el.textContent = '이 기기에 저장'; return; }
  if (state.failedOps.length) { el.className = 'sync err'; el.textContent = `전송 실패 ${state.failedOps.length}`; }
  else if (state.pending) { el.className = 'sync wait'; el.textContent = `대기 ${state.pending}건`; }
  else if (!state.online) { el.className = 'sync off'; el.textContent = '오프라인 · 기기에 저장 중'; }
  else { el.className = 'sync ok'; el.textContent = '동기화됨'; }
}

function renderChips() {
  const inboxCount = state.events.filter((e) => !e.experiment_id && !e.retracted_at).length;
  const chips = openExperiments().map((e) => {
    const n = state.events.filter((v) => v.experiment_id === e.id && !v.retracted_at).length;
    return `<button class="chip" data-action="select" data-id="${e.id}" aria-current="${state.current === e.id}">
      <span class="t">${esc(e.title)}</span><span class="s">${STATUS[e.status]} · 기록 ${n}건</span></button>`;
  });
  const cur = expById(state.current);
  if (cur && cur.status === 'finalized') {
    chips.unshift(`<button class="chip" aria-current="true"><span class="t">${esc(cur.title)}</span><span class="s">확정됨</span></button>`);
  }
  chips.push(`<button class="chip inbox" data-action="select" data-id="${INBOX}" aria-current="${state.current === INBOX}">
    <span class="t">임시 보관함</span><span class="s">미분류 ${inboxCount}건</span></button>`);
  chips.push('<button class="chip add" data-action="new-exp">＋ 새 실험</button>');
  chips.push('<button class="chip add" data-action="all-exps">📚 전체</button>');
  $('#chips').innerHTML = chips.join('');
}

function renderTarget() {
  const opts = openExperiments().map((e) => `<option value="${e.id}" ${state.target === e.id ? 'selected' : ''}>${esc(e.title)}</option>`);
  opts.push(`<option value="${INBOX}" ${state.target === INBOX ? 'selected' : ''}>📥 임시 보관함 (실험 미정)</option>`);
  $('#target').innerHTML = opts.join('');
}

const blobUrls = new Map();
function fileUrl(ev) {
  if (ev.blob) {
    if (!blobUrls.has(ev.id)) blobUrls.set(ev.id, URL.createObjectURL(ev.blob));
    return blobUrls.get(ev.id);
  }
  return ev.file?.url || null;
}

function eventMedia(ev) {
  const url = fileUrl(ev);
  if (!url) return '';
  const mime = ev.blob?.type || ev.file?.mime || '';
  if (ev.kind === 'photo' || mime.startsWith('image/')) return `<img class="thumb" src="${url}" alt="${esc(ev.text || '사진 기록')}" loading="lazy">`;
  if (ev.kind === 'voice' || mime.startsWith('audio/')) return `<audio controls preload="none" src="${url}"></audio>`;
  return `<a href="${url}" target="_blank" rel="noopener">${esc(ev.file?.name || ev.file_name || '첨부 파일')}</a>`;
}

function eventItem(ev, { showMenu = true, num = null } = {}) {
  const k = KINDS[ev.kind] || KINDS.file;
  const badges = [];
  if (num) badges.push(`<span class="badge">E${num}</span>`);
  if (ev.text_origin === 'stt') badges.push('<span class="badge ai">음성 인식 · 검토 필요</span>');
  if (ev.text_origin === 'ocr') badges.push('<span class="badge ai">OCR · 검토 필요</span>');
  if (ev.pending) badges.push('<span class="badge pending">전송 대기</span>');
  if (ev.retracted_at) badges.push(`<span class="badge fail">철회됨: ${esc(ev.retract_reason)}</span>`);
  const m = ev.measurement;
  const measure = m && m.value != null
    ? `<div class="measure">${esc(m.value)} <span>${esc(m.unit || '')}</span>${m.sample ? `<small>검체 ${esc(m.sample)}</small>` : '<small>검체 미지정</small>'}${m.instrument ? `<small>${esc(m.instrument)}</small>` : ''}</div>`
    : '';
  return `<div class="item">
    <div class="meta"><span class="k">${k.icon} ${k.label}</span>${badges.join('')}
      ${showMenu ? `<button class="menu" data-action="event-menu" data-id="${ev.id}" aria-label="기록 메뉴">⋯</button>` : ''}</div>
    ${measure}
    ${ev.text ? `<p class="body-text">${esc(ev.text)}</p>` : ''}
    ${eventMedia(ev)}
  </div>`;
}

function renderTimeline() {
  const view = $('#view');
  const isInbox = state.current === INBOX;
  const exp = expById(state.current);
  const evs = state.events.filter((e) => (isInbox ? !e.experiment_id && !e.retracted_at : e.experiment_id === state.current));

  let head;
  if (isInbox) {
    head = `<div class="card exp-head"><h1>📥 임시 보관함</h1>
      <p>어느 실험의 기록인지 정해지지 않은 사진·메모입니다. 항목의 ⋯ 메뉴에서 실험을 지정하세요.</p></div>`;
  } else if (exp) {
    const live = evs.filter((e) => !e.retracted_at).length;
    head = `<div class="card exp-head">
      <div class="row"><h1>${esc(exp.title)}</h1><span class="badge ${exp.status}">${STATUS[exp.status]}</span>${exp.pending ? '<span class="badge pending">전송 대기</span>' : ''}</div>
      ${exp.purpose ? `<p>목적: ${esc(exp.purpose)}</p>` : '<p>목적 미입력</p>'}
      <p>${dateTime(exp.started_at)} 시작 · 기록 ${live}건</p>
      <div class="row" style="margin-top:12px">
        <button class="btn ai" data-action="open-notebook">📝 실험일지 ${exp.status === 'finalized' ? '보기' : '정리'}</button>
        <button class="btn ghost" data-action="duplicate">⧉ 복제</button>
      </div></div>`;
  } else {
    head = '';
  }

  if (!state.experiments.length && !evs.length) {
    view.innerHTML = `<div class="empty"><b>첫 실험을 시작해 보세요</b>
      실험명만 입력하면 바로 사진·음성·메모를 기록할 수 있습니다.<br>
      실험을 정하지 않고 먼저 기록하면 임시 보관함에 저장됩니다.<br><br>
      <button class="btn primary" data-action="new-exp">＋ 새 실험 시작</button></div>`;
    return;
  }

  let lastDate = '';
  const items = evs.map((ev) => {
    const d = new Date(ev.captured_at).toDateString();
    const sep = d !== lastDate ? `<li class="section-title">${dateLabel(ev.captured_at)}</li>` : '';
    lastDate = d;
    return `${sep}<li class="tl kind-${ev.kind} ${ev.retracted_at ? 'retracted' : ''}" id="ev-${ev.id}">
      <time datetime="${esc(ev.captured_at)}">${time(ev.captured_at)}</time><span class="dot"></span>${eventItem(ev)}</li>`;
  });

  view.innerHTML = `${head}
    ${state.failedOps.length ? `<div class="notice" style="margin-top:12px">⚠ 서버가 거부한 기록 ${state.failedOps.length}건이 이 기기에 보관되어 있습니다.
      <button class="btn" data-action="retry-failed">다시 시도</button></div>` : ''}
    ${items.length ? `<ul class="timeline" style="margin-top:12px">${items.join('')}</ul>`
      : `<div class="empty"><b>아직 기록이 없습니다</b>아래 버튼으로 사진·음성·메모·측정값을 남기세요.<br>시각은 자동으로 기록됩니다.</div>`}`;
}

// ───────────────────────── 시트 / 토스트 ─────────────────────────

function openSheet(html, onMount) {
  const sheet = $('#sheet');
  sheet.innerHTML = html;
  sheet.hidden = false;
  $('#backdrop').hidden = false;
  onMount?.(sheet);
}

function closeSheet() {
  $('#sheet').hidden = true;
  $('#backdrop').hidden = true;
  $('#sheet').innerHTML = '';
  stopRecording?.();
  stopVoiceCam?.();
  stopContinuousCam();
}

let stopVoiceCam = null;

// 손으로 타이핑하기 어려운 사용자를 위해 입력란 옆에 카메라+OCR 버튼을 붙인다.
// label은 그대로 두고 입력 요소만 .field-row로 감싸 카메라 버튼과 나란히 배치한다.
function fieldWithOcr(label, inputHtml, fieldName, { numeric = false } = {}) {
  return `<label class="field">${label}<div class="field-row">${inputHtml}<button type="button" class="ocr-btn" data-ocr="${esc(fieldName)}" data-ocr-type="${numeric ? 'number' : 'text'}" aria-label="카메라로 글자 인식" title="카메라로 글자 인식">📷</button></div></label>`;
}

// 시트 하나에 있는 모든 .ocr-btn에 클릭 위임으로 "사진 찍기 → 자동 인식 → 입력란 채우기"를 연결한다.
function wireOcrButtons(s) {
  s.addEventListener('click', (e) => {
    const btn = e.target.closest('.ocr-btn');
    if (!btn) return;
    e.preventDefault();
    if (btn.disabled) return;
    const field = s.querySelector(`[name="${CSS.escape(btn.dataset.ocr)}"]`);
    if (!field) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.capture = 'environment';
    input.onchange = async () => {
      const file = input.files?.[0];
      input.onchange = null; // 같은 change 이벤트가 중복 전달되어도 두 번째부터는 무시
      if (!file || btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('busy');
      btn.textContent = '⏳';
      try {
        const text = await recognizeText(file);
        const value = btn.dataset.ocrType === 'number' ? firstNumber(text) : text;
        if (!value) {
          toast('글자를 인식하지 못했습니다. 더 가깝고 밝게 찍어 다시 시도하세요.');
          return;
        }
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        field.focus();
      } catch (err) {
        console.error(err);
        toast('인식에 실패했습니다');
      } finally {
        btn.disabled = false;
        btn.classList.remove('busy');
        btn.textContent = '📷';
      }
    };
    input.click();
  });
}

// ── 음성 안내 카메라 입력: 카메라를 켜 둔 채로 "OOO를 보여주세요" → 실시간 인식 → "OOO로 인식되었습니다" →
// 잠시 멈춤(다시 촬영 가능) → 다음 항목으로 자동 진행. 손으로 입력란을 하나하나 누르고 타이핑하기 어려운
// 사용자를 위한 모드로, select(감염병·검사방법 등)는 대상에서 제외하고 텍스트·숫자 입력만 다룬다.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function grabFrame(video) {
  const MAX_W = 640;
  const scale = Math.min(1, MAX_W / video.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
}

// 저장 후에도 카메라를 끄지 않고 다음 항목으로 이어서 촬영할 수 있도록, 스트림을 세션 단위로 유지한다.
// 사용자가 "✕ 취소"를 누르거나 시트를 완전히 닫을 때만 실제로 카메라를 끈다.
let continuousStream = null;
function stopContinuousCam() {
  continuousStream?.getTracks().forEach((t) => t.stop());
  continuousStream = null;
}

/**
 * steps: [{ field, label, prompt, numeric, required }]
 * 완료하면 { [field]: value } 를 resolve, 취소하면 null을 resolve.
 * 이미 켜 둔 카메라(continuousStream)가 있으면 재사용해 다시 권한을 묻거나 화면이 깜빡이지 않는다.
 */
async function voiceGuidedCapture(sheetEl, steps) {
  if (!continuousStream) {
    try {
      continuousStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    } catch {
      toast('카메라를 사용할 수 없습니다 (권한을 확인하세요)');
      return null;
    }
  }
  const stream = continuousStream;
  const overlay = document.createElement('div');
  overlay.className = 'voicecam';
  overlay.innerHTML = `
    <video id="vc-video" autoplay playsinline muted></video>
    <div class="voicecam-overlay">
      <p class="voicecam-caption" id="vc-caption"></p>
      <p class="voicecam-status" id="vc-status"></p>
      <div class="voicecam-actions">
        <button type="button" class="btn ghost" id="vc-retry" hidden>↻ 다시 촬영</button>
        <button type="button" class="btn ghost" id="vc-skip">⏭ 건너뛰기</button>
        <button type="button" class="btn danger" id="vc-cancel">✕ 취소</button>
      </div>
    </div>`;
  sheetEl.appendChild(overlay);
  const video = $('#vc-video', overlay);
  const caption = $('#vc-caption', overlay);
  const status = $('#vc-status', overlay);
  const retryBtn = $('#vc-retry', overlay);
  const skipBtn = $('#vc-skip', overlay);
  const cancelBtn = $('#vc-cancel', overlay);
  video.srcObject = stream;

  let cancelled = false;
  let retryRequested = false;
  let skipRequested = false;
  let closed = false;
  // 취소된 경우에만 카메라를 완전히 끈다. 정상적으로 끝난 경우에는 다음 등록을 바로 이어서 찍을 수 있도록 켜 둔다.
  // OCR 인식(recognizeText)이 몇 초 걸릴 수 있어, 그 응답을 기다리지 않고 버튼을 누른 즉시(동기적으로) 닫는다 —
  // 그래야 "취소를 눌러도 바로 안 닫히는" 지연이 생기지 않는다.
  const closeOverlay = (stopCam) => {
    if (closed) return;
    closed = true;
    if (stopCam) stopContinuousCam();
    overlay.remove();
    stopSpeaking();
    stopVoiceCam = null;
  };
  retryBtn.onclick = () => { retryRequested = true; };
  skipBtn.onclick = () => { skipRequested = true; };
  cancelBtn.onclick = () => { cancelled = true; closeOverlay(true); };
  stopVoiceCam = () => { cancelled = true; closeOverlay(true); };

  await sleep(400); // 카메라 프리뷰가 뜨는 시간을 잠깐 기다려 줌
  const result = {};
  for (const step of steps) {
    if (cancelled) { closeOverlay(true); return null; }
    caption.textContent = step.prompt;
    status.textContent = '';
    retryBtn.hidden = true;
    await speak(step.prompt);

    let value = '';
    while (!cancelled && !skipRequested) {
      status.textContent = '🔎 인식 중…';
      let text = '';
      try { text = await recognizeText(await grabFrame(video)); } catch { /* 한 프레임 실패는 무시하고 계속 */ }
      if (cancelled) { closeOverlay(true); return null; }
      value = step.numeric ? firstNumber(text) : text.trim();
      if (value) {
        status.textContent = `✅ 인식됨: ${value}`;
        retryBtn.hidden = false;
        retryRequested = false;
        await speak(`${value}로 인식되었습니다`);
        // 확인 대기 — "다시 촬영"을 누르면 이 항목을 재시도, 그대로 두면 자동 진행
        const until = Date.now() + 2200;
        while (Date.now() < until && !retryRequested && !cancelled && !skipRequested) await sleep(100);
        if (retryRequested) { value = ''; retryRequested = false; continue; }
        break;
      }
      await sleep(250);
    }
    if (skipRequested) { skipRequested = false; value = ''; }
    if (cancelled) { closeOverlay(true); return null; }
    if (value) result[step.field] = value;
    else if (step.required) { status.textContent = '인식하지 못해 건너뛰었습니다'; }
  }
  await speak('촬영이 끝났습니다');
  closeOverlay(false);
  return result;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function targetSelect(name = 'target') {
  const opts = openExperiments().map((e) => `<option value="${e.id}" ${state.target === e.id ? 'selected' : ''}>${esc(e.title)}</option>`);
  opts.push(`<option value="${INBOX}" ${state.target === INBOX ? 'selected' : ''}>📥 임시 보관함</option>`);
  return `<label class="field">기록할 실험<select name="${name}">${opts.join('')}</select></label>`;
}

const targetValue = (form) => {
  const v = form.elements.target?.value || state.target;
  return v === INBOX ? null : v;
};

async function saveEvent(data) {
  await db.createEvent(data, state.user);
  closeSheet();
  if (data.experiment_id && state.current !== data.experiment_id && state.current !== INBOX) state.current = data.experiment_id;
  if (!data.experiment_id) toast('임시 보관함에 저장했습니다');
  else toast(`${KINDS[data.kind].label} 저장 · ${time(data.captured_at)}`);
  await refresh();
  scheduleSync();
}

// ───────────────────────── 기록 흐름 ─────────────────────────

function photoSheet(file, capturedAt) {
  const url = URL.createObjectURL(file);
  openSheet(`<h2>📷 사진 기록 · ${time(capturedAt)}</h2>
    <form id="f">
      <img class="preview" src="${url}" alt="촬영한 사진">
      <label class="field">한 줄 설명 (선택)<input name="text" placeholder="예: 시약 Lot 번호, PCR 장비 결과 화면" autocomplete="off"></label>
      ${targetSelect()}
      <button class="btn primary block">저장</button>
    </form>`, (s) => {
    $('#f', s).onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      await saveEvent({ experiment_id: targetValue(f), kind: 'photo', text: f.text.value.trim(), captured_at: capturedAt, blob: file, file_name: file.name });
      URL.revokeObjectURL(url);
    };
  });
}

function importSheet(files) {
  const list = [...files];
  openSheet(`<h2>🖼️ ${list.length}개 파일 가져오기</h2>
    <p class="hint">기록 시각은 각 파일의 수정 시각(촬영 시각에 가까움)으로 저장되며, 서버 수신 시각은 별도로 기록됩니다.</p>
    <form id="f">${targetSelect()}<button class="btn primary block">모두 저장</button></form>`, (s) => {
    $('#f', s).onsubmit = async (e) => {
      e.preventDefault();
      const exp = targetValue(e.target);
      for (const file of list) {
        const kind = file.type.startsWith('image/') ? 'photo' : file.type.startsWith('audio/') ? 'voice' : 'file';
        await db.createEvent({ experiment_id: exp, kind, captured_at: db.isoLocal(new Date(file.lastModified || Date.now())), blob: file, file_name: file.name }, state.user);
      }
      closeSheet();
      toast(`${list.length}개 파일을 저장했습니다`);
      await refresh();
      scheduleSync();
    };
  });
}

function memoSheet() {
  const capturedAt = db.isoLocal();
  openSheet(`<h2>✏️ 메모 · ${time(capturedAt)}</h2>
    <form id="f">
      <label class="field">내용<textarea name="text" required placeholder="짧게 적어도 됩니다. 예: 3번 샘플 양 적음, 내일 재확인"></textarea></label>
      <div class="row" style="margin:-4px 0 12px">${QUICK_MEMOS.map((q) => `<button type="button" class="badge" data-quick="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      ${targetSelect()}
      <button class="btn primary block">저장</button>
    </form>`, (s) => {
    const ta = $('textarea', s);
    ta.focus();
    s.querySelectorAll('[data-quick]').forEach((b) => { b.onclick = () => { ta.value = ta.value ? `${ta.value} ${b.dataset.quick}` : b.dataset.quick; ta.focus(); }; });
    $('#f', s).onsubmit = (e) => {
      e.preventDefault();
      const text = e.target.text.value.trim();
      if (text) saveEvent({ experiment_id: targetValue(e.target), kind: 'memo', text, captured_at: capturedAt });
    };
  });
}

async function measureSheet() {
  const capturedAt = db.isoLocal();
  const last = (await db.kv.get('lastMeasure')) || { unit: 'ng/µL', instrument: '' };
  openSheet(`<h2>🔢 측정값 · ${time(capturedAt)}</h2>
    <form id="f">
      <div class="grid2">
        <label class="field">값<input name="value" inputmode="decimal" required placeholder="3.2" autocomplete="off"></label>
        <label class="field">단위<select name="unit">${UNITS.map((u) => `<option ${u === last.unit ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
      </div>
      <label class="field" id="unit-custom" hidden>단위 직접 입력<input name="unitCustom" autocomplete="off"></label>
      <div class="grid2">
        <label class="field">검체번호<input name="sample" placeholder="예: 3" autocomplete="off"></label>
        <label class="field">장비<input name="instrument" value="${esc(last.instrument)}" placeholder="실시간 PCR 장비…" autocomplete="off"></label>
      </div>
      <label class="field">비고 (선택)<input name="text" autocomplete="off"></label>
      ${targetSelect()}
      <button class="btn primary block">저장</button>
    </form>`, (s) => {
    const f = $('#f', s);
    f.value.focus();
    f.unit.onchange = () => { $('#unit-custom', s).hidden = f.unit.value !== '직접 입력'; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const value = Number(f.value.value.replace(',', '.'));
      if (!Number.isFinite(value)) { toast('숫자를 입력하세요'); return; }
      const unit = f.unit.value === '직접 입력' ? f.unitCustom.value.trim() : f.unit.value;
      await db.kv.set('lastMeasure', { unit: f.unit.value, instrument: f.instrument.value.trim() });
      saveEvent({
        experiment_id: targetValue(f), kind: 'measurement', text: f.text.value.trim(), captured_at: capturedAt,
        measurement: { value, unit, sample: f.sample.value.trim() || null, instrument: f.instrument.value.trim() || null },
      });
    };
  });
}

// ── Dynamic Form Engine: workflow_template이 지정한 양식의 필드를 코드 변경 없이 그려 낸다.
function dynamicFieldHtml(formKey, field, enforceRequired) {
  const name = `${formKey}__${field.name}`;
  const required = field.required && enforceRequired;
  const label = `${esc(field.label)}${field.unit ? ` (${esc(field.unit)})` : ''}${field.required ? ' *' : ''}`;
  if (field.type === 'select') {
    const opts = field.options.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
    return `<label class="field">${label}<select name="${name}" ${required ? 'required' : ''}><option value="">선택</option>${opts}</select></label>`;
  }
  if (field.type === 'number') {
    return fieldWithOcr(label, `<input name="${name}" inputmode="decimal" ${required ? 'required' : ''} autocomplete="off">`, name, { numeric: true });
  }
  // lot_picker/equipment_picker은 검사 등록 시 이미 선택했으므로 결과 입력 단계에서는 일반 텍스트로만 보완
  return fieldWithOcr(label, `<input name="${name}" ${required ? 'required' : ''} autocomplete="off">`, name);
}

async function resultFormSheet() {
  const exp = expById(state.target);
  if (!exp || !exp.test_method_id) { toast('감염병·검사방법이 연결된 검사를 기록 대상으로 선택하세요'); return; }
  const master = await loadMasterData();
  const bundle = workflowBundle(master, exp.test_method_id);
  if (!bundle) { toast('이 검사에 연결된 업무 규칙을 찾을 수 없습니다'); return; }
  const forms = [...bundle.requiredForms.map((f) => ({ f, required: true })), ...bundle.relatedForms.map((f) => ({ f, required: false }))];
  const capturedAt = db.isoLocal();
  openSheet(`<h2>📋 결과 입력 · ${esc(exp.title)}</h2>
    <p class="hint">검사방법에 연결된 기록 양식입니다(SOP: ${esc(bundle.sop?.title || '미등록')}). 연관 기록(*)은 해당 단계를 수행했을 때만 입력하세요.</p>
    <form id="f">
      ${forms.map(({ f: form, required }) => required
        ? `<h3>${esc(form.title)}</h3>${form.fields.map((field) => dynamicFieldHtml(form.key, field, required)).join('')}`
        : `<details class="opt-form"><summary>${esc(form.title)} (선택)</summary>${form.fields.map((field) => dynamicFieldHtml(form.key, field, required)).join('')}</details>`).join('')}
      <button class="btn primary block">저장</button>
    </form>`, (s) => {
    wireOcrButtons(s);
    $('#f', s).onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      let saved = 0;
      for (const { f: form } of forms) {
        for (const field of form.fields) {
          const raw = (fd.get(`${form.key}__${field.name}`) || '').toString().trim();
          if (!raw) continue;
          const formFieldKey = `${form.key}.${field.name}`;
          if (field.type === 'number') {
            const value = Number(raw.replace(',', '.'));
            if (!Number.isFinite(value)) continue;
            await db.createEvent({ experiment_id: exp.id, kind: 'measurement', form_field_key: formFieldKey, captured_at: capturedAt, measurement: { value, unit: field.unit || null, sample: null, instrument: null } }, state.user);
          } else {
            await db.createEvent({ experiment_id: exp.id, kind: 'memo', form_field_key: formFieldKey, text: `${field.label}: ${raw}`, captured_at: capturedAt }, state.user);
          }
          saved++;
        }
      }
      closeSheet();
      toast(saved ? `${saved}개 항목을 저장했습니다` : '입력된 항목이 없습니다');
      await refresh();
      scheduleSync();
    };
  });
}

let stopRecording = null;

function voiceSheet() {
  const canRecord = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  if (!canRecord) {
    // 비보안(http) 환경이거나 미지원 브라우저 → 기기 녹음 앱 사용
    toast('브라우저 녹음 불가 — 기기 녹음 앱을 엽니다');
    $('#audio-input').click();
    return;
  }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const useStt = state.stt && SR;
  openSheet(`<h2>🎤 음성 메모</h2>
    <div class="rec"><button class="rec-btn" id="rec" aria-label="녹음 시작">●</button><div class="rec-time" id="rt">0:00</div>
      <p class="hint" id="rh">버튼을 눌러 녹음을 시작하세요. 원본 음성은 그대로 보관됩니다.</p></div>
    <form id="f" hidden>
      <audio id="playback" controls></audio>
      <label class="field">${useStt ? '자동 인식된 내용 (검토 후 수정)' : '내용 요약 (선택)'}<textarea name="text" placeholder="음성 내용을 짧게 적어 두면 실험일지 정리에 사용됩니다"></textarea></label>
      ${targetSelect()}
      <button class="btn primary block">저장</button>
    </form>`, (s) => {
    let rec, chunks = [], startedAt, tick, recog, sttText = '', stream;
    const btn = $('#rec', s);
    stopRecording = () => {
      if (rec && rec.state !== 'inactive') rec.stop();
      recog?.stop();
      stream?.getTracks().forEach((t) => t.stop());
      clearInterval(tick);
      stopRecording = null;
    };
    btn.onclick = async () => {
      if (rec && rec.state === 'recording') { stopRecording(); btn.classList.remove('on'); btn.textContent = '●'; return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        toast('마이크 권한이 필요합니다');
        return;
      }
      startedAt = db.isoLocal();
      rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        $('#playback', s).src = URL.createObjectURL(blob);
        $('#f', s).hidden = false;
        $('#rh', s).textContent = '녹음 완료. 저장하거나 다시 녹음하세요.';
        const f = $('#f', s);
        if (sttText) f.text.value = sttText.trim();
        f.onsubmit = (e) => {
          e.preventDefault();
          const text = f.text.value.trim();
          saveEvent({
            experiment_id: targetValue(f), kind: 'voice', text, text_origin: sttText && text ? 'stt' : 'typed',
            captured_at: startedAt, blob, file_name: `voice-${Date.now()}.${blob.type.includes('mp4') ? 'm4a' : 'webm'}`,
          });
        };
      };
      chunks = [];
      rec.start();
      if (useStt) {
        recog = new SR();
        recog.lang = 'ko-KR';
        recog.continuous = true;
        recog.onresult = (e) => { sttText = [...e.results].map((r) => r[0].transcript).join(' '); };
        try { recog.start(); } catch { /* 일부 브라우저는 동시 사용 불가 */ }
      }
      btn.classList.add('on');
      btn.textContent = '■';
      $('#rh', s).textContent = '녹음 중… 다시 누르면 멈춥니다.';
      const t0 = Date.now();
      tick = setInterval(() => {
        const sec = Math.floor((Date.now() - t0) / 1000);
        $('#rt', s).textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
      }, 250);
    };
  });
}

// ── Dynamic Workflow Engine: 환자·검체 등록 → 감염병·검사방법 선택 → SOP·승인시약·장비 자동 연결
function workflowInfoHtml(bundle) {
  if (!bundle) return '';
  const reagents = bundle.approvedReagents.map((p) => esc(p.name)).join(', ') || '없음';
  const equipment = bundle.equipment.map((e) => esc(e.name)).join(', ') || '없음';
  const forms = bundle.requiredForms.map((f) => esc(f.title)).join(', ') || '없음';
  const related = bundle.relatedForms.map((f) => esc(f.title)).join(', ') || '없음';
  return `<div class="notice" style="margin:8px 0">
    <b>자동 연결됨</b> (업무 규칙 v${bundle.workflow.version})<br>
    적용 SOP: ${esc(bundle.sop?.title || '미등록')}${bundle.sop ? ` (개정 ${esc(bundle.sop.revision_no)})` : ''}<br>
    필요 기록 양식: ${forms}${bundle.relatedForms.length ? ` · 연관 기록: ${related}` : ''}<br>
    승인 시약: ${reagents}<br>
    사용 장비: ${equipment}
  </div>`;
}

// 고시(「감염병 신고를 위한 진단기준 고시」)상 해당 질병에 적용되는 검체·검사기준 — 참고용 표시.
function diagnosticCriteriaHtml(master, diseaseId) {
  const disease = master.diseases.find((d) => d.id === diseaseId);
  if (!disease) return '';
  const dc = diagnosticCriteriaForDisease(master, diseaseId);
  const notice = disease.regulatory_notice_id ? regulatoryNotice(master, disease.regulatory_notice_id) : null;
  const noticeLine = notice
    ? `${esc(notice.title)} (${esc(notice.current_revision.doc_no)}, ${esc(notice.current_revision.effective_date)} ${esc(notice.current_revision.amendment_type)})`
    : '고시 정보 미등록';
  let body;
  if (dc && dc.groups?.length) {
    body = dc.groups.map((g) => {
      const lines = g.criteria.map((c) => `· ${esc(c.specimen_types.join(', '))} → ${esc(c.method)}`).join('<br>');
      return g.label ? `<b>${esc(g.label)}</b><br>${lines}` : lines;
    }).join('<br>');
  } else if (dc?.lab_criteria_note) {
    body = esc(dc.lab_criteria_note);
  } else {
    body = '등록된 검사기준 참고자료가 없습니다.';
  }
  return `<div class="notice" style="margin:8px 0">
    <b>고시상 진단기준</b> (${esc(disease.pathogen || disease.name_en || '')})<br>
    ${body}<br>
    <small>${noticeLine}</small>
  </div>`;
}

async function newExperimentSheet({ autoVoice = false } = {}) {
  const master = await loadMasterData();
  const diseaseOpts = master.diseases.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')
    || '<option value="">(등록된 감염병 없음)</option>';

  openSheet(`<h2>＋ 새 검사 등록</h2>
    <button type="button" class="btn ghost block" id="voice-cam-start" style="margin-bottom:12px">🎙️📷 음성 안내로 촬영해서 입력</button>
    <form id="f">
      <div class="grid2">
        ${fieldWithOcr('방통번호', '<input name="patient_no" required placeholder="예: P-0001" autocomplete="off">', 'patient_no')}
        ${fieldWithOcr('기관검체보유번호', '<input name="specimen_no" required placeholder="예: S-0001" autocomplete="off">', 'specimen_no')}
      </div>
      ${fieldWithOcr('검체 종류 (선택)', '<input name="specimen_type" placeholder="예: 혈액, 가검물" autocomplete="off">', 'specimen_type')}
      <div class="grid2">
        <label class="field">대상 감염병<select name="disease" required><option value="">선택</option>${diseaseOpts}</select></label>
        <label class="field">검사방법<select name="test_method" required disabled><option value="">감염병을 먼저 선택</option></select></label>
      </div>
      <div id="reg-info"></div>
      <div id="wf-info"></div>
      <div class="grid2">
        <label class="field">시약 Lot<select name="reagent_lot" disabled><option value="">검사방법을 먼저 선택</option></select></label>
        <label class="field">장비<select name="equipment" disabled><option value="">검사방법을 먼저 선택</option></select></label>
      </div>
      <div class="grid2" id="new-lot" hidden>
        ${fieldWithOcr('새 Lot 번호', '<input name="new_lot_no" placeholder="예: LOT-2026-01" autocomplete="off">', 'new_lot_no')}
        <label class="field">유효기간<input name="new_lot_expiry" type="date" autocomplete="off"></label>
      </div>
      ${fieldWithOcr('검사 목적 (선택)', '<input name="purpose" placeholder="예: 의심환자 확진 검사" autocomplete="off">', 'purpose')}
      <p class="hint">시작 시각은 자동으로 기록됩니다. 감염병·검사방법을 선택하면 기관 승인 SOP·시약·장비가 자동으로 연결됩니다.</p>
      <button class="btn primary block">검사 등록</button>
    </form>`, (s) => {
    const f = $('#f', s);
    f.patient_no.focus();
    wireOcrButtons(s);
    async function startVoiceCapture() {
      const steps = [
        { field: 'patient_no', prompt: '방통번호를 보여주세요', numeric: false, required: true },
        { field: 'specimen_no', prompt: '기관검체보유번호를 보여주세요', numeric: false, required: true },
        { field: 'specimen_type', prompt: '검체 종류를 보여주세요. 없으면 건너뛰기를 눌러주세요', numeric: false, required: false },
        { field: 'purpose', prompt: '검사 목적을 보여주세요. 없으면 건너뛰기를 눌러주세요', numeric: false, required: false },
      ];
      const result = await voiceGuidedCapture(s, steps);
      if (!result) return;
      for (const [name, value] of Object.entries(result)) {
        if (f[name]) { f[name].value = value; f[name].dispatchEvent(new Event('input', { bubbles: true })); }
      }
      toast('촬영한 내용을 입력했습니다. 감염병·검사방법을 선택해 주세요.');
      f.disease.focus();
    }
    $('#voice-cam-start', s).onclick = startVoiceCapture;
    if (autoVoice) startVoiceCapture();
    let bundle = null;

    async function refreshLots(productIds) {
      const lots = (await db.listReagentLots()).filter((l) => productIds.includes(l.product_id));
      const today = isoDate(new Date());
      const opts = lots.map((l) => {
        const expired = l.expiry_date < today;
        return `<option value="${esc(l.id)}" ${expired ? 'disabled' : ''}>${esc(l.lot_no)} (유효기간 ${esc(l.expiry_date)}${expired ? ' · 만료' : ''})</option>`;
      }).join('');
      f.reagent_lot.innerHTML = `<option value="">새 Lot 등록</option>${opts}`;
      f.reagent_lot.disabled = false;
      $('#new-lot', s).hidden = false;
    }

    f.disease.onchange = () => {
      $('#reg-info', s).innerHTML = f.disease.value ? diagnosticCriteriaHtml(master, f.disease.value) : '';
      const methods = testMethodsForDisease(master, f.disease.value);
      f.test_method.innerHTML = '<option value="">선택</option>' + methods.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} — ${esc(m.product_name)}</option>`).join('');
      f.test_method.disabled = !methods.length;
      bundle = null;
      $('#wf-info', s).innerHTML = '';
      f.reagent_lot.innerHTML = '<option value="">검사방법을 먼저 선택</option>';
      f.reagent_lot.disabled = true;
      f.equipment.innerHTML = '<option value="">검사방법을 먼저 선택</option>';
      f.equipment.disabled = true;
    };

    f.test_method.onchange = async () => {
      bundle = f.test_method.value ? workflowBundle(master, f.test_method.value) : null;
      $('#wf-info', s).innerHTML = workflowInfoHtml(bundle);
      if (!bundle) return;
      await refreshLots(bundle.approvedReagents.map((p) => p.id));
      f.equipment.innerHTML = bundle.equipment.map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('') || '<option value="">없음</option>';
      f.equipment.disabled = !bundle.equipment.length;
    };

    f.reagent_lot.onchange = () => { $('#new-lot', s).hidden = f.reagent_lot.value !== ''; };

    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!bundle) { toast('감염병·검사방법을 선택하세요'); return; }
      const patient = await db.findOrCreatePatient(f.patient_no.value.trim(), state.user);
      const specimen = await db.findOrCreateSpecimen(patient.id, f.specimen_no.value.trim(), f.specimen_type.value.trim(), state.user);
      let reagentLotId = f.reagent_lot.value || null;
      if (!reagentLotId && bundle.approvedReagents.length) {
        if (!f.new_lot_no.value.trim() || !f.new_lot_expiry.value) { toast('시약 Lot을 선택하거나 새 Lot 정보를 입력하세요'); return; }
        const lot = await db.createReagentLot(bundle.approvedReagents[0].id, f.new_lot_no.value.trim(), f.new_lot_expiry.value, state.user);
        reagentLotId = lot.id;
      }
      const exp = await db.createExperiment({
        title: `${bundle.testMethod.name} — ${specimen.org_specimen_no}`,
        purpose: f.purpose.value.trim(),
        specimen_id: specimen.id,
        disease_id: bundle.testMethod.disease_id,
        test_method_id: bundle.testMethod.id,
        workflow_version: bundle.workflow.version,
        reagent_lot_id: reagentLotId,
        equipment_id: f.equipment.value || null,
      }, state.user);
      state.current = exp.id;
      state.target = exp.id;
      state.view = 'timeline';
      await refresh();
      scheduleSync();
      if (continuousStream) {
        // 음성 안내로 카메라를 켜 둔 채였다면 끄지 않고 바로 다음 검사 등록으로 이어간다.
        toast('검사를 등록했습니다. 카메라를 켠 채로 다음 검사를 이어서 촬영합니다.');
        await newExperimentSheet({ autoVoice: true });
      } else {
        closeSheet();
        toast('검사를 등록했습니다');
      }
    };
  });
}

function allExperimentsSheet() {
  const rows = state.experiments.map((e) => `<li><button class="chip" style="width:100%;max-width:none" data-action="select" data-id="${e.id}">
    <span class="t">${esc(e.title)}</span><span class="s">${STATUS[e.status]} · ${dateTime(e.started_at)}</span></button></li>`);
  openSheet(`<h2>📚 전체 실험</h2><ul style="list-style:none;padding:0;margin:0;display:grid;gap:8px">${rows.join('') || '<li class="empty">실험이 없습니다</li>'}</ul>`);
}

function eventMenuSheet(id) {
  const ev = state.events.find((e) => e.id === id);
  if (!ev) return;
  const exp = ev.experiment_id ? expById(ev.experiment_id) : null;
  const locked = exp?.status === 'finalized';
  const moveOpts = openExperiments().filter((e) => e.id !== ev.experiment_id)
    .map((e) => `<option value="${e.id}">${esc(e.title)}</option>`).join('');
  openSheet(`<h2>${KINDS[ev.kind].icon} 원본 기록 정보</h2>
    ${eventItem(ev, { showMenu: false })}
    <table class="mt" style="margin:12px 0">
      <tr><th>입력 시각(기기)</th><td>${dateTime(ev.captured_at)}</td></tr>
      <tr><th>서버 수신 시각</th><td>${ev.received_at ? dateTime(ev.received_at) : '아직 전송 전'}</td></tr>
      <tr><th>작성자</th><td>${esc(ev.author)}</td></tr>
      <tr><th>소속 실험</th><td>${exp ? esc(exp.title) : '임시 보관함'}</td></tr>
      ${ev.file ? `<tr><th>원본 SHA-256</th><td class="hash">${ev.file.sha256}</td></tr>` : ''}
      ${!ev.file && ev.sha256 ? `<tr><th>원본 SHA-256</th><td class="hash">${ev.sha256} (기기 계산)</td></tr>` : ''}
    </table>
    ${ev.file ? `<button class="btn block" data-action="verify-file" data-sha="${ev.file.sha256}">🔒 원본 무결성 확인</button>` : ''}
    ${!ev.file && ev.blob && ev.sha256 && DEVICE_ONLY ? `<button class="btn block" data-action="verify-file" data-id="${ev.id}">🔒 원본 무결성 확인</button>` : ''}
    ${locked || ev.retracted_at ? '<p class="hint" style="margin-top:12px">확정되었거나 철회된 기록은 변경할 수 없습니다.</p>' : `
      <form id="mv" style="margin-top:16px">
        <label class="field">다른 실험으로 이동<select name="to">${moveOpts}${ev.experiment_id ? `<option value="${INBOX}">📥 임시 보관함</option>` : ''}</select></label>
        <button class="btn block" ${moveOpts || ev.experiment_id ? '' : 'disabled'}>이동</button>
      </form>
      <form id="rt" style="margin-top:16px">
        <label class="field">기록 철회 (원본은 삭제되지 않고 철회 표시만 남습니다)<input name="reason" required placeholder="철회 사유" autocomplete="off"></label>
        <button class="btn danger block">철회</button>
      </form>`}`, (s) => {
    const mv = $('#mv', s);
    if (mv) mv.onsubmit = async (e) => {
      e.preventDefault();
      const to = mv.to.value === INBOX ? null : mv.to.value;
      await db.assignEvent(id, to, state.user);
      closeSheet();
      toast('기록을 이동했습니다');
      await refresh();
      scheduleSync();
    };
    const rt = $('#rt', s);
    if (rt) rt.onsubmit = async (e) => {
      e.preventDefault();
      await db.retractEvent(id, rt.reason.value.trim(), state.user);
      closeSheet();
      toast('기록을 철회했습니다');
      await refresh();
      scheduleSync();
    };
  });
}

function settingsSheet(first = false) {
  openSheet(`<h2>${first ? '👋 LabLog AI 시작하기' : '⚙ 설정'}</h2>
    <form id="f">
      <label class="field">연구자 이름 (기록 작성자로 저장됩니다)<input name="user" required value="${esc(state.user)}" autocomplete="name"></label>
      <label class="row" style="gap:10px;margin-bottom:6px"><input type="checkbox" name="stt" ${state.stt ? 'checked' : ''} style="width:22px;height:22px">
        <span>브라우저 음성인식 사용</span></label>
      <p class="hint">일부 브라우저(예: Chrome)는 음성을 외부 서버로 보내 인식합니다. 기관 승인 전에는 끄고 사용하세요.
        로컬 음성인식(Whisper)은 2단계에서 서버에 추가됩니다.</p>
      <button class="btn primary block">저장</button>
    </form>
    ${DEVICE_ONLY ? `<div class="notice" style="margin-top:16px">📱 <b>기기 전용 모드</b> — 모든 기록은 이 휴대폰 브라우저 안에만 저장되며 외부 서버로 전송되지 않습니다.
      브라우저 데이터를 지우거나 기기를 바꾸면 사라지므로 <b>정기적으로 백업</b>하세요.</div>` : ''}
    ${first ? '' : `<div style="margin-top:20px;display:grid;gap:8px">
      ${DEVICE_ONLY ? `<button class="btn block" data-action="backup">💾 전체 백업 내려받기 (사진·음성 포함)</button>
        <button class="btn block" data-action="restore">📂 백업 파일에서 복원</button>` : ''}
      <button class="btn block" data-action="verify-audit">🔒 감사 로그 무결성 검사</button>
      ${state.failedOps.length ? '<button class="btn block" data-action="retry-failed">실패한 전송 다시 시도</button>' : ''}
      ${DEVICE_ONLY ? '' : `<p class="hint">전송 대기 ${state.pending}건 · 실패 ${state.failedOps.length}건 · 모든 기록은 먼저 이 기기에 저장됩니다.</p>`}</div>`}`, (s) => {
    const f = $('#f', s);
    if (first) f.user.focus();
    f.onsubmit = async (e) => {
      e.preventDefault();
      state.user = f.user.value.trim();
      state.stt = f.stt.checked;
      await db.kv.set('user', state.user);
      await db.kv.set('stt', state.stt);
      closeSheet();
      render();
    };
  });
}

// ───────────────────────── 실험일지(검토·확정) ─────────────────────────

function nbEvents(expId) {
  // 서버 출력 문서와 같은 순서(E1, E2, …)
  return state.events.filter((e) => e.experiment_id === expId && !e.retracted_at).sort(byTime);
}

async function openNotebook() {
  state.view = 'notebook';
  state.nb = { loading: true, revisions: [], idx: -1, working: null, editing: false, dirty: false, error: null };
  render();
  window.scrollTo(0, 0);
  await loadNotebook();
}

async function loadNotebook(selectId) {
  const nb = state.nb;
  try {
    if (state.pending) await runSync();
    const data = DEVICE_ONLY ? await local.experimentDetail(state.current) : await db.api(`/api/experiments/${state.current}`, { user: state.user });
    nb.revisions = data.revisions;
    nb.idx = selectId ? data.revisions.findIndex((r) => r.id === selectId) : data.revisions.length - 1;
    nb.working = nb.idx >= 0 ? structuredClone(data.revisions[nb.idx].content) : null;
    nb.dirty = false;
    nb.editing = false;
    nb.error = null;
  } catch (e) {
    nb.error = e.status === 404 ? '이 실험이 아직 서버에 전송되지 않았습니다. 동기화 후 다시 시도하세요.' : e.message;
  }
  nb.loading = false;
  render();
}

function sentenceHtml(s, si, i, evIndex, editable) {
  const nums = [...new Set(s.sources.map((id) => evIndex.get(id)).filter(Boolean))].sort((a, b) => a - b);
  const chips = nums.length > 3
    ? `<button class="src" data-action="src" data-ids="${esc(s.sources.join(','))}">E${nums[0]}–E${nums[nums.length - 1]}</button>`
    : nums.map((n) => `<button class="src" data-action="src" data-ids="${esc(state.nb.idxToId[n])}">E${n}</button>`).join('');
  return `<li class="sent ${s.origin}" data-si="${si}" data-i="${i}">
    <span class="mk" title="${s.origin === 'ai' ? 'AI가 정리한 문장' : '연구자 작성/수정'}">${s.origin === 'ai' ? '◇' : '◆'}</span>
    <span class="tx" ${editable ? 'contenteditable="true"' : ''}>${esc(s.text)}</span>${chips}
    ${editable ? `<button class="edit" data-action="del-sent" title="문장 삭제">✕</button>` : ''}</li>`;
}

// 일부 브라우저는 한글 파일명을 "download"로 바꾸므로 ASCII 이름을 쓴다(제목은 문서 안에 있음).
const mdName = (exp, rev) => `lablog_${exp.started_at.slice(0, 10).replaceAll('-', '')}_${exp.id.slice(0, 8)}_v${rev.version}.md`;
const hwpxName = (exp, rev) => `lablog_${exp.started_at.slice(0, 10).replaceAll('-', '')}_${exp.id.slice(0, 8)}_v${rev.version}.hwpx`;

// 미리보기·HWPX 공통: 현재 보고 있는 실험일지 리비전을 결과서 모델(title/approval/h/kv/table 블록)로 만든다.
async function currentReportModel() {
  const exp = expById(state.current);
  const rev = state.nb?.revisions[state.nb.idx];
  if (!exp || !rev) throw new Error('먼저 실험일지 초안을 만들어 주세요');
  const events = nbEvents(exp.id);
  const audit = await db.verifyAuditChain();
  const context = await local.buildWorkflowContext(exp);
  return buildReportModel({ exp, rev, events, audit, context });
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function renderNotebook() {
  const view = $('#view');
  const exp = expById(state.current);
  const nb = state.nb;
  if (!exp || !nb) { state.view = 'timeline'; renderTimeline(); return; }
  const evs = nbEvents(exp.id);
  const evIndex = new Map(evs.map((e, i) => [e.id, i + 1]));
  nb.idxToId = Object.fromEntries(evs.map((e, i) => [i + 1, e.id]));
  const rev = nb.revisions[nb.idx];
  const latest = nb.idx === nb.revisions.length - 1;
  const locked = exp.status === 'finalized';
  const canEdit = rev && latest && !locked;

  const pills = nb.revisions.map((r, i) => `<button class="rev-pill" data-action="rev" data-i="${i}" aria-current="${i === nb.idx}">
    v${r.version} ${r.origin === 'ai' ? 'AI 초안' : '연구자'}${r.status === 'final' ? ' ✅' : ''}</button>`).join('');

  let body = '';
  if (nb.loading) body = '<div class="empty">불러오는 중…</div>';
  else if (nb.error) body = `<div class="notice">⚠ ${esc(nb.error)}</div>`;
  else if (!rev) {
    body = `<div class="empty"><b>아직 실험일지 초안이 없습니다</b>
      기록 ${evs.length}건을 바탕으로 AI가 초안을 만듭니다.<br>기록되지 않은 내용은 만들지 않고, 부족한 정보는 질문으로 알려 드립니다.</div>`;
  } else {
    const c = nb.working;
    const sections = c.sections.map((s, si) => `<h2>${esc(s.heading)}</h2><ul>${s.sentences.map((x, i) => sentenceHtml(x, si, i, evIndex, nb.editing)).join('')}</ul>`).join('');
    const table = c.measurements.length ? `<h2>측정값 표</h2><table class="mt"><tr><th>시각</th><th>검체</th><th>값</th><th>출처</th><th></th></tr>
      ${c.measurements.map((m) => `<tr><td>${esc(m.time)}</td><td>${m.sample ? esc(m.sample) : '<span class="badge review">확인 필요</span>'}</td>
        <td><b>${esc(m.value)}</b> ${esc(m.unit)}</td><td>${{ structured: '직접 입력', typed: '메모', stt: '음성 인식', ocr: 'OCR' }[m.origin] || esc(m.origin)}</td>
        <td>${evIndex.get(m.source) ? `<button class="src" data-action="src" data-ids="${m.source}">E${evIndex.get(m.source)}</button>` : ''}</td></tr>`).join('')}</table>` : '';
    const qs = c.questions.length ? `<div class="questions"><h2>🙋 연구자 확인 필요 (${c.questions.length})</h2>
      ${c.questions.map((q, qi) => `<div class="q"><p>${esc(q.text)}</p>
        ${canEdit ? `<form class="row" data-q="${qi}"><input name="a" placeholder="답변 입력 → 일지에 반영" autocomplete="off"><button class="btn">반영</button>
          <button type="button" class="btn ghost" data-action="dismiss-q" data-q="${qi}" title="해당 없음">해당 없음</button></form>` : ''}</div>`).join('')}</div>` : '';
    const signed = rev.status === 'final'
      ? `<div class="signed">✅ ${esc(rev.signed_by)} 확정 · ${dateTime(rev.signed_at)}<div class="hash">내용 해시 ${rev.content_sha256}</div></div>` : '';
    body = `<div class="card nb">${sections}${table}${qs}${signed}</div>`;
  }

  view.innerHTML = `<div class="nb-toolbar">
      <button class="btn" data-action="close-notebook">← 타임라인</button>
      <div class="revs">${pills}</div><span class="spacer"></span>
      ${!locked ? `<button class="btn ai" data-action="gen-draft" ${nb.loading ? 'disabled' : ''}>✨ ${rev ? '초안 다시 생성' : 'AI 초안 생성'}</button>` : ''}
    </div>
    <div class="exp-head" style="margin:4px 0 8px"><h1>📝 ${esc(exp.title)}</h1>
      <div class="legend"><span><b style="color:var(--ai)">◇</b> AI가 원본을 정리한 문장</span><span><b style="color:var(--brand)">◆</b> 연구자 작성·수정</span><span><span class="src">E3</span> 근거 원본 기록(탭하여 확인)</span></div></div>
    ${body}
    ${rev ? `<div class="row end" style="margin-top:16px">
      ${DEVICE_ONLY ? `<button class="btn" data-action="export-md">⬇ Markdown</button>`
        : `<a class="btn" href="/api/experiments/${exp.id}/export.md?revision=${rev.id}" download="${esc(mdName(exp, rev))}">⬇ Markdown</a>`}
      <button class="btn" data-action="export-preview">👀 미리보기</button>
      <button class="btn" data-action="export-hwpx">📥 HWPX로 내보내기</button>
      ${canEdit ? `<button class="btn" data-action="toggle-edit">${nb.editing ? '편집 완료' : '✎ 문장 편집'}</button>
        <button class="btn primary" data-action="save-rev" ${nb.dirty ? '' : 'disabled'}>💾 수정본 저장</button>
        <button class="btn primary" data-action="finalize">✅ 검토 완료·확정</button>` : ''}
    </div>` : ''}`;

  // 편집 내용 반영
  view.querySelectorAll('.sent .tx[contenteditable]').forEach((el) => {
    el.oninput = () => {
      const li = el.closest('.sent');
      const s = nb.working.sections[li.dataset.si].sentences[li.dataset.i];
      s.text = el.textContent.trim();
      if (s.origin !== 'researcher') { s.origin = 'researcher'; li.className = 'sent researcher'; li.querySelector('.mk').textContent = '◆'; }
      nb.dirty = true;
      $('[data-action="save-rev"]').disabled = false;
    };
  });
  view.querySelectorAll('form[data-q]').forEach((form) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      const answer = form.a.value.trim();
      if (!answer) return;
      const q = nb.working.questions[form.dataset.q];
      let sec = nb.working.sections.find((s) => s.key === 'answers');
      if (!sec) { sec = { key: 'answers', heading: '연구자 확인 답변', sentences: [] }; nb.working.sections.push(sec); }
      sec.sentences.push({ text: `${q.text.replace(/\s*\(.*?기록\)$/, '')} → ${answer}`, sources: q.sources, origin: 'researcher' });
      nb.working.questions.splice(form.dataset.q, 1);
      nb.dirty = true;
      render();
    };
  });
}

async function generateDraft() {
  const nb = state.nb;
  nb.loading = true;
  render();
  try {
    if (state.pending) await runSync();
    if (state.pending) throw new Error('전송 대기 중인 기록이 있어 초안을 만들 수 없습니다. 네트워크를 확인하세요.');
    const rev = DEVICE_ONLY ? await local.generateDraft(state.current, state.user)
      : await db.api(`/api/experiments/${state.current}/draft`, { method: 'POST', user: state.user });
    toast(`AI 초안 v${rev.version} 생성 — 질문 ${rev.content.questions.length}건`);
    await runSync();
    await loadNotebook(rev.id);
  } catch (e) {
    nb.loading = false;
    toast(e.message);
    render();
  }
}

async function saveRevision() {
  const nb = state.nb;
  const rev = nb.revisions[nb.idx];
  const rev2 = DEVICE_ONLY ? await local.saveRevision(state.current, nb.working, rev.id, state.user)
    : await db.api(`/api/experiments/${state.current}/revisions`, { method: 'POST', user: state.user, json: { content: nb.working, parent_id: rev.id } });
  toast(`수정본 v${rev2.version} 저장 (이전 버전은 보존됨)`);
  await loadNotebook(rev2.id);
  return rev2;
}

function finalizeSheet() {
  const nb = state.nb;
  const open = nb.working.questions.length;
  openSheet(`<h2>✅ 실험일지 확정</h2>
    <p class="hint">확정하면 이 실험의 기록과 일지가 잠기며 더 이상 수정할 수 없습니다. 서명자·시각·내용 해시가 감사 로그에 남습니다.</p>
    ${open ? `<div class="notice" style="margin-bottom:12px">⚠ 미해결 확인 사항 ${open}건이 있습니다. 확정 문서에 '미해결'로 표시됩니다.</div>` : ''}
    <form id="f">
      <label class="field">서명자<input name="signer" required value="${esc(state.user)}"></label>
      <label class="row" style="gap:10px;margin-bottom:16px;align-items:flex-start"><input type="checkbox" name="ok" required style="width:22px;height:22px;flex:none">
        <span>AI가 정리한 문장(◇)과 근거 원본 기록을 검토했으며, 내용이 실제 실험과 일치함을 확인합니다.</span></label>
      <button class="btn primary block">서명하고 확정</button>
    </form>`, (s) => {
    $('#f', s).onsubmit = async (e) => {
      e.preventDefault();
      try {
        let rev = nb.revisions[nb.idx];
        if (nb.dirty) rev = await saveRevision();
        const signer = e.target.signer.value.trim();
        if (DEVICE_ONLY) await local.finalizeRevision(rev.id, signer, state.user);
        else await db.api(`/api/revisions/${rev.id}/finalize`, { method: 'POST', user: state.user, json: { signer } });
        closeSheet();
        toast('실험일지를 확정했습니다');
        await runSync();
        await loadNotebook();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

function sourcesSheet(ids) {
  const evs = ids.map((id) => state.events.find((e) => e.id === id)).filter(Boolean);
  const idx = new Map(nbEvents(state.current).map((e, i) => [e.id, i + 1]));
  openSheet(`<h2>🔎 근거 원본 기록</h2>
    <p class="hint">AI 문장은 아래 원본 기록만을 근거로 작성되었습니다.</p>
    <div style="display:grid;gap:10px">${evs.map((e) => `<div><div class="hash" style="margin-bottom:4px">E${idx.get(e.id) || '?'} · ${dateTime(e.captured_at)} · ${esc(e.author)}</div>${eventItem(e, { showMenu: false })}</div>`).join('')}</div>`);
}

// ───────────────────────── 이벤트 연결 ─────────────────────────

const actions = {
  sync: () => (DEVICE_ONLY ? toast('기기 전용 모드 — 기록은 이 기기에만 저장됩니다. 설정에서 백업하세요.') : runSync().then((r) => toast(r.online ? `동기화 완료 (${r.sent}건 전송)` : '서버에 연결할 수 없습니다 — 기록은 이 기기에 안전하게 보관 중'))),
  settings: () => settingsSheet(),
  select: (el) => { state.current = el.dataset.id; state.view = 'timeline'; if (el.dataset.id !== INBOX && expById(el.dataset.id)?.status !== 'finalized') state.target = el.dataset.id; closeSheet(); render(); },
  'new-exp': () => newExperimentSheet(),
  'all-exps': () => allExperimentsSheet(),
  duplicate: () => newExperimentSheet(),
  photo: () => $('#camera-input').click(),
  import: () => $('#import-input').click(),
  memo: () => memoSheet(),
  measure: () => measureSheet(),
  voice: () => voiceSheet(),
  'result-form': () => resultFormSheet(),
  'event-menu': (el) => eventMenuSheet(el.dataset.id),
  'retry-failed': async () => { await db.retryFailed(); closeSheet(); await runSync(); },
  'verify-file': async (el) => {
    try {
      const r = el.dataset.id ? { intact: await local.verifyFile(el.dataset.id) } : await db.api(`/api/files/${el.dataset.sha}/verify`, { user: state.user });
      toast(r.intact ? '✅ 원본 파일이 저장 시점과 동일합니다' : '⚠ 원본 해시 불일치 — 관리자에게 알리세요');
    } catch (e) { toast(e.message); }
  },
  'verify-audit': async () => {
    try {
      const r = DEVICE_ONLY ? await db.verifyAuditChain() : await db.api('/api/audit/verify', { user: state.user });
      toast(r.intact ? `✅ 감사 로그 ${r.entries}건 정상` : `⚠ 감사 로그 #${r.first_broken_seq}부터 불일치`);
    } catch (e) { toast(e.message); }
  },
  'open-notebook': () => openNotebook(),
  'close-notebook': () => { state.view = 'timeline'; state.nb = null; render(); },
  'gen-draft': () => {
    if (state.nb?.dirty && !confirm('저장하지 않은 수정 내용이 있습니다. 새 초안을 만들까요?')) return;
    generateDraft();
  },
  rev: (el) => {
    const nb = state.nb;
    if (nb.dirty && !confirm('저장하지 않은 수정 내용이 사라집니다. 계속할까요?')) return;
    nb.idx = Number(el.dataset.i);
    nb.working = structuredClone(nb.revisions[nb.idx].content);
    nb.dirty = false;
    nb.editing = false;
    render();
  },
  'toggle-edit': () => { state.nb.editing = !state.nb.editing; render(); },
  'del-sent': (el) => {
    const li = el.closest('.sent');
    state.nb.working.sections[li.dataset.si].sentences.splice(li.dataset.i, 1);
    state.nb.working.sections = state.nb.working.sections.filter((s) => s.sentences.length);
    state.nb.dirty = true;
    render();
  },
  'dismiss-q': (el) => { state.nb.working.questions.splice(el.dataset.q, 1); state.nb.dirty = true; render(); },
  'save-rev': () => saveRevision().catch((e) => toast(e.message)),
  finalize: () => finalizeSheet(),
  'export-md': async () => {
    try {
      const exp = expById(state.current);
      const rev = state.nb.revisions[state.nb.idx];
      const md = await local.exportMarkdown(exp.id, rev.id);
      downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), mdName(exp, rev));
    } catch (e) { toast(e.message); }
  },
  'export-preview': async () => {
    try {
      const model = await currentReportModel();
      const pages = renderPages(model, {});
      openSheet(`<h2>👀 결과서 미리보기</h2><div class="paper">${pages.join('')}</div>
        <div class="row end" style="margin-top:16px"><button class="btn" data-action="close-sheet">닫기</button></div>`);
    } catch (e) { toast(e.message); }
  },
  'export-hwpx': async () => {
    try {
      if (typeof JSZip === 'undefined') throw new Error('JSZip 로드 실패 (네트워크 확인)');
      const exp = expById(state.current);
      const rev = state.nb.revisions[state.nb.idx];
      const model = await currentReportModel();
      const blob = await buildHwpx(model, {}, { JSZip, templateUrl: '/template.hwpx', program: 'LabLog AI' });
      downloadBlob(blob, hwpxName(exp, rev));
      toast('HWPX로 저장했습니다. 한글에서 열어 확인해 주세요.');
    } catch (e) { toast(e.message); }
  },
  'close-sheet': () => closeSheet(),
  backup: async () => {
    const blob = await local.exportBackup();
    const d = new Date();
    downloadBlob(blob, `lablog-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`);
    await db.kv.set('lastBackup', d.toISOString());
    toast('백업 파일을 내려받았습니다');
  },
  restore: () => $('#restore-input').click(),
  src: (el) => sourcesSheet(el.dataset.ids.split(',')),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  e.preventDefault();
  actions[el.dataset.action](el);
});
$('#backdrop').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
$('#target').addEventListener('change', (e) => { state.target = e.target.value; db.kv.set('target', state.target); });

$('#camera-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  const capturedAt = db.isoLocal();
  e.target.value = '';
  if (file) photoSheet(file, capturedAt);
});
$('#import-input').addEventListener('change', (e) => {
  const files = e.target.files;
  if (files.length) importSheet(files);
  e.target.value = '';
});
$('#audio-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  await saveEvent({ experiment_id: state.target === INBOX ? null : state.target, kind: 'voice', captured_at: db.isoLocal(new Date(file.lastModified || Date.now())), blob: file, file_name: file.name });
});

$('#restore-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = await local.importBackup(file, state.user);
    closeSheet();
    toast(r.merged ? `기존 데이터에 ${r.added}건을 병합했습니다` : `백업에서 ${r.added}건을 복원했습니다`);
    state.current = null;
    await refresh();
  } catch (err) { toast(err.message); }
});

window.addEventListener('online', () => { state.online = true; scheduleSync(0); });
window.addEventListener('offline', () => { state.online = false; renderSync(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleSync(0); });
setInterval(() => { if (state.pending) runSync(); }, 30000);

// ───────────────────────── 시작 ─────────────────────────

(async function init() {
  state.user = (await db.kv.get('user')) || '';
  state.stt = (await db.kv.get('stt')) || false;
  state.target = (await db.kv.get('target')) || null;
  await refresh();
  if (!state.user) settingsSheet(true);
  // 기기 전용 모드에서는 브라우저가 저장 공간을 임의로 비우지 않도록 요청
  if (DEVICE_ONLY) navigator.storage?.persist?.().catch(() => {});
  runSync();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
