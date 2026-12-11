// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// PRNT 플라크 세기 화면: 사진 올리기 → 플레이트 범위 지정 → 웰 자동 검출(+수정) → 앙상블 검출(워커) → 보정 → 결과표/PRNT50·80·90 → 보고서
import { fitWellGrid, refineWellCenter, toChannel, judgeCountability, prntInterpolate, detectColorBlobs, inferWellGrid, EDGE_EXCLUDE_FRAC, detectBlobs, splitMergedBlobs, discStats } from './prnt-calc.js';
import { buildModel } from './prnt-report.js';
import { renderPages, buildHwpx } from './eds-report.js';
import { VERSION, APP_INFO } from './version.js';
import { preloadPlaqueModel, runPlaqueProbability } from './prnt-ai.js';
import { available as trainAvailable, submitTrainingSample } from './prnt-training.js';

// AI 모델이 매긴 확률(0~255 채널)에 적용하는 문턱값 — 학습 때 쓴 공개 데이터셋으로 비교해 본 결과
// 0.5(=127)가 평균오차·상관계수 모두 가장 낫더(sweep_threshold.mjs). 색상 임계값 방식과 달리 웰마다 자동 조정하지 않는다.
const AI_PROB_THRESHOLD = 127;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ANALYSIS_MAX = 1400; // 분석·표시용 캔버스 긴 변 최대 픽셀
const WELL_LAYOUT = { 6: { rows: 2, cols: 3 }, 12: { rows: 3, cols: 4 }, 24: { rows: 4, cols: 6 } };
// 표준 평저(flat-bottom) 배양 플레이트의 공칭 웰 지름(mm, 제조사 카탈로그 기준 — 브랜드마다 ±1mm 정도 다를 수 있어요).
// 자(ruler)를 따로 안 대도, 이미 찾은 웰의 화면 지름(px)과 이 값을 나눠 mm↔px 환산 비율을 자동으로 구한다.
const STANDARD_WELL_DIAM_MM = { 6: 34.8, 12: 22.1, 24: 15.6 };
const JUDGE_BADGE = { ok: ['OK', '#12804a'], tntc: ['TNTC', '#c0362c'], too_few: ['너무 적음', '#8a7366'] };
const wellName = (row, col) => String.fromCharCode(65 + row) + (col + 1);

export function initPrnt({ $, saveBlob }) {
  const S = {
    img: null, fileName: '', w: 0, h: 0,
    bbox: null, dragBbox: null,
    wellType: 12, wells: [], results: new Map(), // key = `${row},${col}`
    meta: new Map(), // key -> { dilution: number|null, isControl: bool }
    correctMode: false, correctAction: 'add', dragWell: null, resizeWell: null,
    channels: ['green', 'invSat'], minDiamMm: '', pxPerMm: null, worker: null, lastTotalRuns: 0, swapRC: false, useAi: false,
    prnt: null, controlMean: null, magnifyMode: false, magnifyLook: false,
  };
  let activeDraftId = null;
  const key = (row, col) => `${row},${col}`;
  const canvas = $('prntCanvas'), ctx = canvas.getContext('2d');
  // 분석(웰 검출·플라크 검출)은 항상 이 "깨끗한" 오프스크린 캔버스에서 픽셀을 읽는다 — 화면용 canvas/ctx는
  // 웰 원·라벨·마커 오버레이가 매번 그 위에 그려지므로, 거기서 getImageData를 하면 오버레이 색이 플라크로 오검출된다
  // (실측으로 확인된 버그: 이전 실행의 주황색 마커 테두리가 다음 검출의 입력 픽셀로 들어갔었음).
  const base = document.createElement('canvas'), baseCtx = base.getContext('2d');

  // ---------- 사진 올리기 ----------
  function loadImage(file) {
    const msg = $('prntMsg'); msg.className = 'note'; msg.textContent = '불러오는 중…';
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, ANALYSIS_MAX / Math.max(img.naturalWidth, img.naturalHeight));
      S.img = img; S.fileName = file.name; S.w = Math.round(img.naturalWidth * scale); S.h = Math.round(img.naturalHeight * scale);
      S.bbox = null; S.wells = []; S.results.clear(); S.meta.clear(); S.prnt = null; S.controlMean = null;
      canvas.width = S.w; canvas.height = S.h; base.width = S.w; base.height = S.h;
      baseCtx.drawImage(S.img, 0, 0, S.w, S.h);
      msg.textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB — 이 컴퓨터의 브라우저 안에서만 읽어요.`;
      $('prntBody').hidden = false;
      $('prntDeletePhoto').hidden = false;
      drawBase(); renderTable();
      tryAutoDetectWells(); // 범위를 직접 그리지 않아도 바로 찾아본다 — 못 찾으면 기존 방식(드래그) 안내로 조용히 넘어간다
    };
    img.onerror = () => { msg.className = 'pberr'; msg.textContent = '이미지를 읽지 못했어요.'; };
    img.src = url;
  }
  // ---------- 사진 삭제: 처음(사진 올리기 전) 상태로 되돌린다 ----------
  function deletePhoto() {
    S.img = null; S.fileName = ''; S.w = 0; S.h = 0; S.bbox = null; S.dragBbox = null;
    S.wells = []; S.results.clear(); S.meta.clear(); S.prnt = null; S.controlMean = null;
    $('prntBody').hidden = true; $('prntDeletePhoto').hidden = true;
    $('prntMsg').className = 'note'; $('prntMsg').textContent = '';
    $('prntFile').value = '';
  }
  $('prntDeletePhoto').addEventListener('click', deletePhoto);
  // ---------- 웰 범위 다시 그리기: 찾은 웰을 지워서 사진 위 드래그로 플레이트 범위를 새로 그릴 수 있게 한다 ----------
  $('prntRedoRange').addEventListener('click', () => {
    if (!S.img) return;
    S.wells = []; S.results.clear(); S.meta.clear(); S.prnt = null; S.controlMean = null; S.bbox = null;
    drawOverlay(); renderTable();
    $('prntMsg').className = 'note'; $('prntMsg').textContent = '웰을 지웠어요. 사진 위를 드래그해 플레이트 범위를 새로 그린 뒤 "웰 자동 검출"을 눌러 주세요.';
  });
  const input = $('prntFile'), drop = $('prntDrop');
  input.addEventListener('change', () => { if (input.files[0]) loadImage(input.files[0]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer?.files?.[0]; if (f) loadImage(f); });
  $('prntSample').addEventListener('click', async () => {
    try { const res = await fetch('samples/demo_prnt.png'); if (!res.ok) throw new Error('샘플을 불러오지 못했어요'); loadImage(new File([await res.blob()], 'demo_prnt.png', { type: 'image/png' })); }
    catch (e) { const m = $('prntMsg'); m.className = 'pberr'; m.textContent = e.message; }
  });

  // ---------- 카메라로 바로 찍기 ----------
  // 여러 프레임을 찍어 픽셀마다 중앙값을 합성한다 — 손이 흔들려 생기는 반짝임(반사광)이나
  // 센서 잡음은 매 프레임 위치가 달라서 중앙값에서 사라지고, 진짜 염색 패턴만 남는다
  // (CLAUDE.md 원래 계획에 있던 아이디어 — 오늘 찾은 반사광 글레어 문제를 직접 줄여 준다).
  const CAM_FRAMES = 8, CAM_INTERVAL_MS = 90, CAM_MAX = 1600;
  let camStream = null;
  async function camStop() {
    if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
    $('prntCamVideo').srcObject = null;
    liveStop();
  }
  $('prntCamOpen').addEventListener('click', async () => {
    const msg = $('prntMsg');
    if (!navigator.mediaDevices?.getUserMedia) { msg.className = 'pberr'; msg.textContent = '이 브라우저(또는 이 연결)에서는 카메라를 쓸 수 없어요. HTTPS 주소에서 열어 주세요.'; return; }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
      $('prntCamVideo').srcObject = camStream;
      $('prntCamMsg').className = 'note'; $('prntCamMsg').textContent = '화면 가운데 점선 사각형 안에 플레이트 전체가 들어오게 맞추고 "촬영"을 눌러 주세요. 가능하면 손을 가만히 두세요 — 여러 장을 합쳐서 반사광·잡음을 줄여요.';
      $('prntCam').showModal();
      liveStart();
    } catch (e) {
      msg.className = 'pberr';
      msg.textContent = e?.name === 'NotAllowedError' ? '카메라 권한이 거부됐어요. 브라우저 설정에서 허용해 주세요.' : '카메라를 열지 못했어요: ' + (e?.message || e);
    }
  });
  $('prntCamClose').addEventListener('click', () => { camStop(); $('prntCam').close(); });
  $('prntCam').addEventListener('close', camStop);

  // ---------- 실시간 미리보기(베타): 촬영 전에도 화면에 웰·어림 개수를 바로 겹쳐 보여준다 ----------
  // 정확한 검출(앙상블/AI)은 느려서(수백ms~2초) 매 프레임엔 못 쓴다 — 대신 작게 줄인 프레임에 가벼운 단일 문턱값
  // 검출만 주기적으로 돌려 "대략 이 정도"를 보여주고, 실제 숫자는 기존처럼 "촬영" 후 "검출 실행"에서 구한다.
  const LIVE_MAX = 640, LIVE_INTERVAL_MS = 1100;
  let liveTimer = null, liveBusy = false;
  const liveCanvas = document.createElement('canvas'), liveCtx = liveCanvas.getContext('2d', { willReadFrequently: true });
  function liveStart() {
    liveStop();
    liveTimer = setInterval(liveTick, LIVE_INTERVAL_MS);
  }
  function liveStop() {
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
    const ov = $('prntCamOverlay'); if (ov) ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
  }
  function liveTick() {
    if (liveBusy) return;
    const video = $('prntCamVideo');
    if (!video.videoWidth) return;
    liveBusy = true;
    try {
      const scale = Math.min(1, LIVE_MAX / Math.max(video.videoWidth, video.videoHeight));
      const lw = Math.round(video.videoWidth * scale), lh = Math.round(video.videoHeight * scale);
      liveCanvas.width = lw; liveCanvas.height = lh;
      liveCtx.drawImage(video, 0, 0, lw, lh);
      const pixels = liveCtx.getImageData(0, 0, lw, lh).data;
      const blobs = detectColorBlobs(pixels, lw, lh);
      let { rows, cols } = WELL_LAYOUT[S.wellType]; if (S.swapRC) [rows, cols] = [cols, rows];
      const res = inferWellGrid(blobs, rows, cols);
      const overlay = $('prntCamOverlay'), vb = video.getBoundingClientRect(), wrapB = video.parentElement.getBoundingClientRect();
      overlay.width = vb.width; overlay.height = vb.height;
      overlay.style.left = `${vb.left - wrapB.left}px`; overlay.style.top = `${vb.top - wrapB.top}px`;
      overlay.style.width = `${vb.width}px`; overlay.style.height = `${vb.height}px`;
      const octx = overlay.getContext('2d'); octx.clearRect(0, 0, overlay.width, overlay.height);
      const liveMsg = $('prntCamLiveMsg');
      if (!res || res.matchedCount / (rows * cols) < 0.5) {
        liveMsg.textContent = '실시간 미리보기(참고용) — 플레이트 전체가 사각형 안에 또렷이 보이게 맞춰 주세요.';
        return;
      }
      const sx = overlay.width / lw, sy = overlay.height / lh;
      const green = toChannel(pixels, lw, lh, 'green');
      let total = 0;
      for (const well of res.wells) {
        if (!well.matched) continue;
        const st = discStats(green, lw, lh, well, { edgeExclude: Math.round(well.r * EDGE_EXCLUDE_FRAC) });
        const blobsHere = detectBlobs(green, lw, lh, well, st.mean + 1.5 * st.std, { edgeExclude: Math.round(well.r * EDGE_EXCLUDE_FRAC), minAreaPx: Math.max(1, Math.round(well.r * well.r * 0.0006)), maxAreaPx: well.r * well.r * 0.35 });
        const { count } = splitMergedBlobs(blobsHere);
        total += count;
        octx.save();
        octx.strokeStyle = '#39ff6a'; octx.lineWidth = 2; octx.shadowColor = '#39ff6a'; octx.shadowBlur = 6;
        octx.beginPath(); octx.arc(well.cx * sx, well.cy * sy, well.r * Math.min(sx, sy), 0, Math.PI * 2); octx.stroke();
        octx.shadowBlur = 0; octx.fillStyle = '#39ff6a'; octx.font = 'bold 13px sans-serif';
        octx.strokeStyle = '#000'; octx.lineWidth = 3; octx.strokeText(String(count), well.cx * sx - 6, well.cy * sy + 4);
        octx.fillText(String(count), well.cx * sx - 6, well.cy * sy + 4);
        octx.restore();
      }
      liveMsg.textContent = `실시간 미리보기(참고용) — 웰 ${res.matchedCount}/${rows * cols}개 인식, 합계 약 ${total}개. 정확한 개수는 촬영 후 확인해 주세요.`;
    } finally {
      liveBusy = false;
    }
  }
  $('prntCamShot').addEventListener('click', async () => {
    const video = $('prntCamVideo'), shotBtn = $('prntCamShot'), camMsg = $('prntCamMsg');
    if (!video.videoWidth) return;
    shotBtn.disabled = true; camMsg.className = 'note'; camMsg.textContent = `촬영 중… (${CAM_FRAMES}장을 합쳐요)`;
    const scale = Math.min(1, CAM_MAX / Math.max(video.videoWidth, video.videoHeight));
    const cw = Math.round(video.videoWidth * scale), ch = Math.round(video.videoHeight * scale);
    const grab = document.createElement('canvas'); grab.width = cw; grab.height = ch;
    const gctx = grab.getContext('2d', { willReadFrequently: true });
    const frames = [];
    for (let i = 0; i < CAM_FRAMES; i++) {
      gctx.drawImage(video, 0, 0, cw, ch);
      frames.push(gctx.getImageData(0, 0, cw, ch).data);
      if (i < CAM_FRAMES - 1) await new Promise((r) => setTimeout(r, CAM_INTERVAL_MS));
    }
    const n = frames.length, mid = n >> 1, out = new Uint8ClampedArray(frames[0].length);
    const col = new Uint8ClampedArray(n);
    for (let i = 0; i < out.length; i++) {
      if (i % 4 === 3) { out[i] = 255; continue; } // 알파
      for (let f = 0; f < n; f++) col[f] = frames[f][i];
      col.sort();
      out[i] = n % 2 ? col[mid] : ((col[mid - 1] + col[mid]) >> 1);
    }
    const outCanvas = document.createElement('canvas'); outCanvas.width = cw; outCanvas.height = ch;
    outCanvas.getContext('2d').putImageData(new ImageData(out, cw, ch), 0, 0);
    outCanvas.toBlob((blob) => {
      shotBtn.disabled = false;
      if (!blob) { camMsg.className = 'pberr'; camMsg.textContent = '사진으로 저장하지 못했어요. 다시 시도해 주세요.'; return; }
      camStop(); $('prntCam').close();
      loadImage(new File([blob], `camera_${Date.now()}.png`, { type: 'image/png' }));
    }, 'image/png');
  });

  // ---------- 캔버스 그리기 ----------
  function drawBase() {
    ctx.clearRect(0, 0, S.w, S.h);
    ctx.drawImage(S.img, 0, 0, S.w, S.h);
  }
  function drawOverlay() {
    drawBase();
    if (S.bbox && !S.wells.length) {
      ctx.save(); ctx.strokeStyle = '#2f80ed'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
      ctx.strokeRect(S.bbox.x0, S.bbox.y0, S.bbox.x1 - S.bbox.x0, S.bbox.y1 - S.bbox.y0); ctx.restore();
    }
    for (const w of S.wells) {
      const r = S.results.get(key(w.row, w.col));
      const ok = !r ? null : r.judge;
      // 형광색 + 바깥쪽 어두운 테두리(halo) + 은은한 발광(glow) — 보라색 염색이든 흰 배경이든 상관없이 잘 보이게 한다.
      const neon = ok === 'tntc' ? '#ff3b6b' : ok === 'too_few' ? '#ffd400' : '#39ff6a';
      ctx.save();
      ctx.beginPath(); ctx.arc(w.cx, w.cy, w.r, 0, Math.PI * 2); ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.stroke();
      ctx.beginPath(); ctx.arc(w.cx, w.cy, w.r, 0, Math.PI * 2); ctx.lineWidth = 2.2; ctx.strokeStyle = neon; ctx.shadowColor = neon; ctx.shadowBlur = 8; ctx.stroke(); ctx.shadowBlur = 0;
      ctx.fillStyle = neon; ctx.beginPath(); ctx.arc(w.cx, w.cy, 4, 0, Math.PI * 2); ctx.fill(); // 중심 손잡이
      const label = wellName(w.row, w.col) + (r ? ` · ${r.count}` : '');
      ctx.font = 'bold 13px sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.strokeText(label, w.cx - w.r, w.cy - w.r - 4);
      ctx.fillStyle = neon; ctx.fillText(label, w.cx - w.r, w.cy - w.r - 4);
      ctx.restore();
      if (r) for (const b of r.blobs) {
        const conf = b.confidence ?? 1;
        ctx.save(); ctx.strokeStyle = b.manual ? '#12804a' : `rgba(255,70,20,${0.35 + conf * 0.65})`; ctx.lineWidth = b.manual ? 2 : 1.6;
        ctx.beginPath(); ctx.arc(b.cx, b.cy, Math.max(3, Math.sqrt(b.area / Math.PI)), 0, Math.PI * 2); ctx.stroke();
        if (b.merged) { ctx.fillStyle = '#c0362c'; ctx.font = '10px sans-serif'; ctx.fillText(`×${b.estCount}`, b.cx + 4, b.cy - 4); }
        ctx.restore();
      }
    }
  }
  // 마우스 drag든 손가락 터치든 같은 좌표 계산을 쓴다. 터치는 touchend에 clientX/Y가 없어 changedTouches를 본다.
  const clientXY = (e) => (e.touches?.[0] ?? e.changedTouches?.[0] ?? e);
  // 가로·세로 배율을 따로 구한다 — 일부 브라우저는 CSS에서 canvas 가로세로 비율을 안 지키고 다르게 늘릴 때가 있어서
  // (실측: Safari에서 폭만 줄고 높이는 원본 그대로라 좌표가 어긋남), 폭 기준 하나로 퉁치면 세로축이 틀어질 수 있다.
  const pt = (e) => { const c = clientXY(e), b = canvas.getBoundingClientRect(); return { x: (c.clientX - b.left) * (S.w / b.width), y: (c.clientY - b.top) * (S.h / b.height) }; };
  function wellAt(x, y) { return S.wells.find((w) => { const dx = x - w.cx, dy = y - w.cy; return dx * dx + dy * dy <= w.r * w.r; }); }
  // 터치 목표 크기는 "화면에 보이는 크기"로 고정해야 한다 — 캔버스 내부 해상도는 그대로인데 폰에서 화면이 훨씬 작게 줄어 보이므로,
  // 고정 내부 픽셀 값은 폰에서 손가락 끝보다 훨씬 작아진다. 지금 화면 배율로 환산해 "화면 기준 cssPx"만큼의 내부 반지름을 돌려준다.
  const touchRadiusPx = (cssPx) => { const b = canvas.getBoundingClientRect(); return cssPx * ((S.w / b.width + S.h / b.height) / 2); };
  const DRAG_HANDLE_CSS_PX = 20;

  // ---------- 돋보기(확대경) ----------
  // 작은 화면에서는 손가락이 터치 지점을 가려서 웰 중심을 정밀하게 맞추기 어렵다 — 드래그 중엔 터치 지점 바로
  // 위(손가락에 안 가리는 쪽)에 확대한 모습 + 십자선을 띄운다. "돋보기로 보기"를 켜면 아무것도 옮기지 않고
  // 그냥 눌러서 자세히 들여다볼 수도 있다.
  const magEl = $('prntMagnifier'), magCanvas = $('prntMagnifierCanvas'), magCtx = magCanvas.getContext('2d');
  const MAG_SIZE = 150, MAG_ZOOM = 3;
  magCanvas.width = MAG_SIZE; magCanvas.height = MAG_SIZE;
  function showMagnifier(p, clientX, clientY) {
    const wrapRect = canvas.parentElement.getBoundingClientRect();
    const srcSize = MAG_SIZE / MAG_ZOOM;
    const sx = Math.max(0, Math.min(S.w - srcSize, p.x - srcSize / 2)), sy = Math.max(0, Math.min(S.h - srcSize, p.y - srcSize / 2));
    magCtx.imageSmoothingEnabled = false;
    magCtx.clearRect(0, 0, MAG_SIZE, MAG_SIZE);
    magCtx.drawImage(canvas, sx, sy, srcSize, srcSize, 0, 0, MAG_SIZE, MAG_SIZE); // canvas(화면용, 오버레이 포함)를 그대로 확대
    const cx = ((p.x - sx) / srcSize) * MAG_SIZE, cy = ((p.y - sy) / srcSize) * MAG_SIZE; // 정확히 가리키는 지점 십자선
    magCtx.strokeStyle = 'rgba(57,255,106,0.9)'; magCtx.lineWidth = 1;
    magCtx.beginPath(); magCtx.moveTo(cx - 8, cy); magCtx.lineTo(cx + 8, cy); magCtx.moveTo(cx, cy - 8); magCtx.lineTo(cx, cy + 8); magCtx.stroke();
    // 터치 지점 바로 위/아래는 손가락에 가려 잘 안 보인다 — 터치 지점 오른쪽으로 비켜 띄운다
    // (오른쪽 공간이 모자라면 왼쪽으로 뒤집는다).
    const rightLeft = clientX - wrapRect.left + 36;
    const left = rightLeft + MAG_SIZE <= wrapRect.width ? rightLeft : clientX - wrapRect.left - MAG_SIZE - 36;
    const top = clientY - wrapRect.top - MAG_SIZE / 2;
    magEl.style.left = `${Math.max(0, Math.min(wrapRect.width - MAG_SIZE, left))}px`;
    magEl.style.top = `${Math.max(0, Math.min(wrapRect.height - MAG_SIZE, top))}px`;
    magEl.style.display = 'block';
  }
  function hideMagnifier() { magEl.style.display = 'none'; }
  $('prntMagnifyMode').addEventListener('change', () => { S.magnifyMode = $('prntMagnifyMode').checked; });

  // ---------- 플레이트 범위 드래그 지정 (마우스 + 터치 공용) ----------
  function dragStart(e) {
    if (!S.img) return;
    e.preventDefault(); // 터치에서 페이지 스크롤·확대 대신 캔버스 드래그로 쓴다
    const p = pt(e), c = clientXY(e);
    if (S.correctMode && S.wells.length) { const well = wellAt(p.x, p.y); if (well) openZoomModal(well); return; }
    if (S.wells.length) { // 웰 중심 드래그로 위치 수정 (Alt를 누른 채 드래그하면 크기 조절)
      const handle = touchRadiusPx(DRAG_HANDLE_CSS_PX);
      const w = S.wells.find((w0) => { const dx = p.x - w0.cx, dy = p.y - w0.cy; return Math.sqrt(dx * dx + dy * dy) < handle; });
      if (w) {
        if (e.altKey) { S.resizeWell = w; showMagnifier(p, c.clientX, c.clientY); return; }
        S.dragWell = w; showMagnifier(p, c.clientX, c.clientY); return;
      }
    }
    if (S.magnifyMode) { S.magnifyLook = true; showMagnifier(p, c.clientX, c.clientY); return; } // 그냥 둘러보기 — 아무것도 옮기지 않는다
    S.dragBbox = { a: p, b: p };
  }
  function dragMove(e) {
    if (!S.img) return;
    if (S.dragWell) { e.preventDefault(); const p = pt(e), c = clientXY(e); S.dragWell.cx = p.x; S.dragWell.cy = p.y; drawOverlay(); showMagnifier(p, c.clientX, c.clientY); return; }
    if (S.resizeWell) {
      e.preventDefault(); const p = pt(e), c = clientXY(e), w = S.resizeWell;
      const dx = p.x - w.cx, dy = p.y - w.cy;
      w.r = Math.max(8, Math.min(Math.min(S.w, S.h) / 2, Math.sqrt(dx * dx + dy * dy)));
      drawOverlay(); showMagnifier(p, c.clientX, c.clientY);
      return;
    }
    if (S.magnifyLook) { e.preventDefault(); const p = pt(e), c = clientXY(e); showMagnifier(p, c.clientX, c.clientY); return; }
    if (!S.dragBbox) return;
    e.preventDefault();
    S.dragBbox.b = pt(e);
    S.bbox = { x0: Math.min(S.dragBbox.a.x, S.dragBbox.b.x), y0: Math.min(S.dragBbox.a.y, S.dragBbox.b.y), x1: Math.max(S.dragBbox.a.x, S.dragBbox.b.x), y1: Math.max(S.dragBbox.a.y, S.dragBbox.b.y) };
    drawOverlay();
  }
  function dragEnd() {
    if (S.dragWell) { S.dragWell = null; recountAfterMove(); }
    if (S.resizeWell) { S.resizeWell = null; recountAfterMove(); }
    S.dragBbox = null;
    S.magnifyLook = false;
    hideMagnifier();
  }
  canvas.addEventListener('mousedown', dragStart);
  window.addEventListener('mousemove', dragMove);
  window.addEventListener('mouseup', dragEnd);
  canvas.addEventListener('touchstart', dragStart, { passive: false });
  window.addEventListener('touchmove', dragMove, { passive: false });
  window.addEventListener('touchend', dragEnd);
  window.addEventListener('touchcancel', dragEnd);
  function recountAfterMove() { /* 수동으로 위치만 옮긴 경우 — 다시 "검출 실행"을 눌러야 그 위치로 다시 센다 */ renderTable(); }

  // ---------- 1) 웰 자동 검출 ----------
  // 찾은 웰 목록을 확정(중심 미세 보정 + mm 환산 + 표시)하는 공통 마무리 — 범위-드래그 방식과 색 기반 자동 검출 둘 다 이걸 쓴다.
  function finalizeWells(wells, note) {
    const imgData = baseCtx.getImageData(0, 0, S.w, S.h).data;
    const green = toChannel(imgData, S.w, S.h, 'green');
    wells = wells.map((w) => refineWellCenter(green, S.w, S.h, w, { searchPx: Math.round(w.r * 0.12) }));
    S.wells = wells; S.results.clear();
    for (const w of wells) if (!S.meta.has(key(w.row, w.col))) S.meta.set(key(w.row, w.col), { dilution: null, isControl: false });
    const avgDiamPx = (wells.reduce((a, w) => a + w.r, 0) / wells.length) * 2;
    S.pxPerMm = avgDiamPx / STANDARD_WELL_DIAM_MM[S.wellType];
    $('prntScaleNote').textContent = `웰 지름 ${avgDiamPx.toFixed(0)}px ≈ ${STANDARD_WELL_DIAM_MM[S.wellType]}mm(${S.wellType}웰 표준 규격) 기준 → 1mm ≈ ${S.pxPerMm.toFixed(1)}px로 자동 환산했어요.`;
    const msg = $('prntMsg'); msg.className = 'note'; msg.textContent = note;
    drawOverlay(); renderTable();
  }
  // 사진을 올리자마자 범위를 직접 그리지 않아도 되도록, 염색된 웰(채도 높은 원형 얼룩)을 바로 찾아본다.
  // 자신 없으면(크기가 들쭉날쭉하거나 절반 넘게 못 찾으면) 조용히 포기하고 기존 방식(범위 드래그)으로 넘어간다 — 틀린 추측을 자신 있게 보여주는 것보다 낫다.
  // pickType: true면 6/12/24웰을 다 시도해 "몇 웰 플레이트인지"까지 자동으로 판단한다(사진을 새로 올렸을 때).
  // false면 사용자가 지금 고른 웰 수(+행↔열 바꾸기)만 쓴다 — 사용자가 드롭다운을 직접 바꾼 경우, 그 선택을 존중한다.
  function tryAutoDetectWells(pickType = true) {
    const imgData = baseCtx.getImageData(0, 0, S.w, S.h).data;
    const blobs = detectColorBlobs(imgData, S.w, S.h);
    const types = pickType ? Object.keys(WELL_LAYOUT).map(Number) : [S.wellType];
    let best = null;
    for (const type of types) {
      const base = WELL_LAYOUT[type];
      for (const swap of [false, true]) {
        const rows = swap ? base.cols : base.rows, cols = swap ? base.rows : base.cols;
        const res = inferWellGrid(blobs, rows, cols);
        if (!res) continue;
        const frac = res.matchedCount / (rows * cols);
        // 더 많이 맞춘(matchedCount가 큰) 쪽을 우선한다 — 더 적은 웰 수로 "다 맞았다"고 쉽게 우기는 걸 막는다.
        if (!best || res.matchedCount > best.res.matchedCount || (res.matchedCount === best.res.matchedCount && frac > best.frac)) {
          best = { type, rows, cols, swap, res, frac };
        }
      }
    }
    if (!best) { $('prntMsg').className = 'note'; $('prntMsg').textContent += ' 플레이트 범위를 자동으로 찾지 못했어요 — 사진 위를 드래그해서 범위를 표시한 뒤 "웰 자동 검출"을 눌러 주세요.'; return false; }
    if (pickType) { S.wellType = best.type; $('prntWellType').value = String(best.type); }
    S.swapRC = best.swap; $('prntSwapRC').checked = best.swap;
    const missing = best.res.wells.filter((w) => !w.matched).length;
    const typeNote = pickType ? `${best.type}웰 플레이트로 보여요. ` : '';
    finalizeWells(best.res.wells, `${typeNote}사진에서 웰 ${best.res.matchedCount}/${best.rows * best.cols}개를 자동으로 찾았어요${missing ? ` (${missing}개는 추정 위치 — 원 가운데 점을 드래그해 옮겨 주세요)` : ''}. 다르면 드래그로 옮기고 "검출 실행"을 눌러 주세요.`);
    return true;
  }
  // 사용자가 드롭다운에서 직접 웰 수를 고른 경우엔 그 선택을 존중한다(자동으로 다른 웰 수를 다시 우기지 않는다).
  $('prntWellType').addEventListener('change', () => { S.wellType = +$('prntWellType').value; if (S.img) tryAutoDetectWells(false); });
  $('prntSwapRC').addEventListener('change', () => { S.swapRC = $('prntSwapRC').checked; });
  $('prntDetectWells').addEventListener('click', () => {
    const msg = $('prntMsg');
    if (!S.img) { msg.className = 'pberr'; msg.textContent = '먼저 사진을 올려 주세요.'; return; }
    // 먼저 색 기반 자동 검출을 다시 시도한다(사진은 그대로라 몇 번을 눌러도 같은 결과 — 드래그한 범위에 그냥 고르게
    // 배치하는 방식보다 훨씬 정확하다). 그래도 못 찾을 때만 드래그한 범위 안에 고르게 배치하는 최후 수단으로 넘어간다.
    if (tryAutoDetectWells(false)) return;
    if (!S.bbox || S.bbox.x1 - S.bbox.x0 < 20 || S.bbox.y1 - S.bbox.y0 < 20) { msg.className = 'pberr'; msg.textContent = '캔버스 위에서 드래그해 플레이트 범위를 먼저 표시해 주세요.'; return; }
    let { rows, cols } = WELL_LAYOUT[S.wellType]; if (S.swapRC) [rows, cols] = [cols, rows];
    const wells = fitWellGrid(S.bbox, rows, cols, 0.42);
    finalizeWells(wells, `웰 ${wells.length}개를 찾았어요. 중심이 어긋나면 원 가운데 점을 드래그해 옮기고 "검출 실행"을 눌러 주세요.`);
  });

  // ---------- 2) 앙상블 검출 (워커) ----------
  function worker() { return (S.worker ??= new Worker('./prnt-worker.js', { type: 'module' })); }
  $('prntChannels').addEventListener('change', () => {
    S.channels = [...$('prntChannels').querySelectorAll('input[type=checkbox]:checked')].map((c) => c.value);
  });
  $('prntMinDiam').addEventListener('input', () => { S.minDiamMm = $('prntMinDiam').value; });
  $('prntUseAi').addEventListener('change', () => {
    S.useAi = $('prntUseAi').checked;
    if (S.useAi) preloadPlaqueModel(); // 버튼을 누르기 전에 미리 불러둬서(약 480KB) 실제 분석 때 기다리는 시간을 줄인다.
  });
  function applyWorkerResults(results) {
    S.lastTotalRuns = results[0]?.totalRuns ?? S.channels.length * 4;
    for (const r of results) {
      const k = key(r.row, r.col);
      const avgConf = r.blobs.length ? r.blobs.reduce((a, b) => a + (b.confidence ?? 1), 0) / r.blobs.length : 1;
      S.results.set(k, { count: r.count, judge: r.judge, blobs: r.blobs, confidence: avgConf, manual: false });
    }
  }
  function runHeuristicDetect() {
    return new Promise((resolve, reject) => {
      const imgData = baseCtx.getImageData(0, 0, S.w, S.h);
      const wellsPlain = S.wells.map((w) => ({ row: w.row, col: w.col, cx: w.cx, cy: w.cy, r: w.r }));
      const w = worker();
      w.onmessage = (e) => {
        const { ok, error, results } = e.data;
        if (!ok) { reject(new Error(error)); return; }
        resolve(results);
      };
      const minDiamMmVal = Number(S.minDiamMm); const minDiamMm = S.minDiamMm !== '' && Number.isFinite(minDiamMmVal) && minDiamMmVal > 0 ? minDiamMmVal : null;
      w.postMessage({ pixels: imgData.data.buffer, w: S.w, h: S.h, wells: wellsPlain, wellType: S.wellType, channels: S.channels, refine: false, minDiamMm, pxPerMm: S.pxPerMm }, [imgData.data.buffer]);
    });
  }
  // AI 모드: 색상 임계값 앙상블 대신, 학습된 모델이 뽑은 플라크 확률맵 하나로 웰마다 detectBlobs+splitMergedBlobs를 돌린다
  // (여러 채널 다수결이 아니라 모델 하나의 결과이므로 confidence는 늘 100%로 둔다 — 색상 방식과 비교할 때 참고).
  async function runAiDetect() {
    const imgData = baseCtx.getImageData(0, 0, S.w, S.h);
    const probChannel = await runPlaqueProbability(imgData.data, S.w, S.h);
    const minDiamMmVal = Number(S.minDiamMm); const minDiamMm = S.minDiamMm !== '' && Number.isFinite(minDiamMmVal) && minDiamMmVal > 0 ? minDiamMmVal : null;
    const minAreaFromMm = minDiamMm && S.pxPerMm ? Math.PI * ((minDiamMm / 2) * S.pxPerMm) ** 2 : null;
    return S.wells.map((well) => {
      const minAreaPx = minAreaFromMm ?? Math.max(2, Math.round(well.r * well.r * 0.0006));
      const blobs = detectBlobs(probChannel, S.w, S.h, well, AI_PROB_THRESHOLD, { minAreaPx, maxAreaPx: well.r * well.r * 0.35 });
      const { count, blobs: splitBlobs } = splitMergedBlobs(blobs);
      const judge = judgeCountability(count, S.wellType);
      return { row: well.row, col: well.col, count, judge, totalRuns: 1, blobs: splitBlobs };
    });
  }
  $('prntRunDetect').addEventListener('click', async () => {
    const msg = $('prntMsg');
    if (!S.wells.length) { msg.className = 'pberr'; msg.textContent = '먼저 "1) 웰 자동 검출"을 눌러 주세요.'; return; }
    if (!S.useAi && !S.channels.length) { msg.className = 'pberr'; msg.textContent = '검출 채널을 하나 이상 선택해 주세요.'; return; }
    msg.className = 'note';
    msg.textContent = S.useAi ? '검출하는 중… (처음 켤 때는 모델을 불러오는 시간이 조금 더 걸려요)' : '검출하는 중… (사진이 크면 몇 초 걸려요)';
    try {
      const results = S.useAi ? await runAiDetect() : await runHeuristicDetect();
      applyWorkerResults(results);
      msg.className = 'note'; msg.textContent = '검출 완료. 표에서 희석배수·대조군을 지정하고, 필요하면 사진을 클릭해 플라크를 보정하세요.';
      drawOverlay(); renderTable();
    } catch (err) {
      msg.className = 'pberr'; msg.textContent = '검출 실패: ' + (err.message || String(err));
    }
  });

  // ---------- 보정 모드: 클릭으로 플라크 추가·삭제 ----------
  $('prntCorrect').addEventListener('change', () => { S.correctMode = $('prntCorrect').checked; });
  // 검출 표시(웰 원·플라크 마커)가 그려진 화면 그대로를 사진 한 장(PNG)으로 저장 — 보고서 없이 사진만 필요할 때
  $('prntSavePng').addEventListener('click', () => {
    const msg = $('prntMsg');
    if (!S.img) { msg.className = 'pberr'; msg.textContent = '먼저 사진을 올려 주세요.'; return; }
    canvas.toBlob((blob) => {
      if (!blob) { msg.className = 'pberr'; msg.textContent = 'PNG로 저장하지 못했어요.'; return; }
      saveBlob(blob, `${baseName()}_검출결과.png`);
    }, 'image/png');
  });
  // ---------- 웰 정밀 보정(확대 모달): 추가는 늘 새로 생기고, 기존 표시는 "삭제" 모드에서만 지워진다 ----------
  const zoomDlg = $('prntZoom'), zoomCanvas = $('prntZoomCanvas'), zoomCtx = zoomCanvas.getContext('2d');
  const ZOOM_SIZE = 640, ZOOM_BASE_MARGIN = 1.15; // 배율 1배일 때 웰 지름 기준 여유
  const ZOOM_MIN = 1, ZOOM_MAX = 8, ZOOM_STEP = 1.35;
  let zoomCrop = null; // { sx, sy, side, scale } — 지금 모달에 보이는 원본 이미지 좌표계 ↔ 확대 캔버스 좌표계 변환
  let zoomLevel = 2.2; // "➕/➖"나 마우스 휠로 바꿀 수 있다 — 웰 사이를 이동해도 그대로 유지된다
  function wellResult(well) {
    const k = key(well.row, well.col);
    let r = S.results.get(k);
    if (!r) { r = { count: 0, judge: 'ok', blobs: [], confidence: 1, manual: true }; S.results.set(k, r); }
    return r;
  }
  function renderZoom() {
    const well = S.zoomWell; if (!well) return;
    const side = Math.max(20, Math.min(S.w, S.h, (well.r * 2 * ZOOM_BASE_MARGIN) / zoomLevel));
    const sx = Math.max(0, Math.min(S.w - side, well.cx - side / 2)), sy = Math.max(0, Math.min(S.h - side, well.cy - side / 2));
    const scale = ZOOM_SIZE / side;
    zoomCrop = { sx, sy, side, scale };
    zoomCtx.clearRect(0, 0, ZOOM_SIZE, ZOOM_SIZE);
    zoomCtx.drawImage(base, sx, sy, side, side, 0, 0, ZOOM_SIZE, ZOOM_SIZE);
    const toZ = (x, y) => [(x - sx) * scale, (y - sy) * scale];
    const [wcx, wcy] = toZ(well.cx, well.cy);
    zoomCtx.save(); zoomCtx.strokeStyle = 'rgba(57,255,106,.8)'; zoomCtx.lineWidth = 2;
    zoomCtx.beginPath(); zoomCtx.arc(wcx, wcy, well.r * scale, 0, Math.PI * 2); zoomCtx.stroke(); zoomCtx.restore();
    const r = wellResult(well);
    r.blobs.forEach((b) => {
      const [bx, by] = toZ(b.cx, b.cy);
      zoomCtx.save(); zoomCtx.strokeStyle = b.manual ? '#12804a' : 'rgba(255,70,20,.85)'; zoomCtx.lineWidth = 2.5;
      zoomCtx.beginPath(); zoomCtx.arc(bx, by, Math.max(6, Math.sqrt(b.area / Math.PI) * scale), 0, Math.PI * 2); zoomCtx.stroke(); zoomCtx.restore();
    });
    $('prntZoomWell').textContent = wellName(well.row, well.col);
    const badge = JUDGE_BADGE[r.judge] ?? ['–', '#666'];
    $('prntZoomBadge').textContent = `${r.count}개 · ${badge[0]}`;
    $('prntZoomBadge').style.color = badge[1];
    $('prntZoomLevel').textContent = `${zoomLevel.toFixed(1)}×`;
  }
  function setZoomLevel(next) {
    zoomLevel = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, next));
    renderZoom();
  }
  $('prntZoomIn').addEventListener('click', () => setZoomLevel(zoomLevel * ZOOM_STEP));
  $('prntZoomOut').addEventListener('click', () => setZoomLevel(zoomLevel / ZOOM_STEP));
  zoomCanvas.addEventListener('wheel', (e) => { e.preventDefault(); setZoomLevel(zoomLevel * (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)); }, { passive: false });
  function openZoomModal(well) {
    S.zoomWell = well;
    renderZoom();
    zoomDlg.showModal();
  }
  function zoomPt(e) {
    const c = e.touches?.[0] ?? e.changedTouches?.[0] ?? e, b = zoomCanvas.getBoundingClientRect();
    const zx = (c.clientX - b.left) * (ZOOM_SIZE / b.width), zy = (c.clientY - b.top) * (ZOOM_SIZE / b.height);
    return { x: zoomCrop.sx + zx / zoomCrop.scale, y: zoomCrop.sy + zy / zoomCrop.scale, zx, zy };
  }
  function zoomCommit(well, r) {
    r.count = r.blobs.reduce((a, b) => a + (b.estCount ?? 1), 0); r.judge = judgeCountability(r.count, S.wellType); r.manual = true;
    S.results.set(key(well.row, well.col), r);
    renderZoom(); drawOverlay(); renderTable();
  }
  function zoomClick(e) {
    e.preventDefault();
    const well = S.zoomWell; if (!well || !zoomCrop) return;
    const p = zoomPt(e), r = wellResult(well);
    if (S.correctAction === 'delete') {
      const hit = r.blobs.findIndex((b) => { const dx = (b.cx - p.x) * zoomCrop.scale, dy = (b.cy - p.y) * zoomCrop.scale; return Math.sqrt(dx * dx + dy * dy) <= Math.max(14, Math.sqrt(b.area / Math.PI) * zoomCrop.scale); });
      if (hit >= 0) r.blobs.splice(hit, 1);
    } else {
      r.blobs.push({ cx: p.x, cy: p.y, area: Math.PI * 9, confidence: 1, manual: true, merged: false, estCount: 1 });
    }
    zoomCommit(well, r);
  }
  zoomCanvas.addEventListener('mousedown', zoomClick);
  zoomCanvas.addEventListener('touchstart', zoomClick, { passive: false });
  function setZoomAction(a) {
    S.correctAction = a;
    $('prntZoomAdd').classList.toggle('on', a === 'add');
    $('prntZoomDel').classList.toggle('on', a === 'delete');
  }
  $('prntZoomAdd').addEventListener('click', () => setZoomAction('add'));
  $('prntZoomDel').addEventListener('click', () => setZoomAction('delete'));
  function zoomNav(dir) {
    const sorted = S.wells.slice().sort((a, b) => a.row - b.row || a.col - b.col);
    const i = sorted.findIndex((w) => w === S.zoomWell);
    const next = sorted[(i + dir + sorted.length) % sorted.length];
    if (next) openZoomModal(next);
  }
  $('prntZoomPrev').addEventListener('click', () => zoomNav(-1));
  $('prntZoomNext').addEventListener('click', () => zoomNav(1));
  $('prntZoomClose').addEventListener('click', () => zoomDlg.close());

  // ---------- 결과표(희석·대조군 지정 + PRNT 계산) ----------
  function renderTable() {
    if (!S.wells.length) { $('prntTable').innerHTML = ''; $('prntPrntOut').innerHTML = ''; return; }
    const rows = S.wells.slice().sort((a, b) => a.row - b.row || a.col - b.col).map((w) => {
      const k = key(w.row, w.col), r = S.results.get(k), m = S.meta.get(k) ?? { dilution: null, isControl: false };
      const badge = r ? JUDGE_BADGE[r.judge] ?? ['–', '#666'] : ['–', '#999'];
      return `<tr data-k="${k}"><td>${wellName(w.row, w.col)}</td><td>${r ? r.count : '–'}${r?.manual ? ' <small>(보정됨)</small>' : ''}</td>` +
        `<td><span style="color:${badge[1]};font-weight:700">${badge[0]}</span></td>` +
        `<td>${r ? Math.round((r.confidence ?? 1) * 100) + '%' : '–'}</td>` +
        `<td><label class="chk"><input type="checkbox" class="pControl" ${m.isControl ? 'checked' : ''}> 대조군</label></td>` +
        `<td><input class="txt pDilution" type="text" inputmode="numeric" style="width:90px" placeholder="희석배수(예 40)" value="${m.dilution ?? ''}" ${m.isControl ? 'disabled' : ''}></td></tr>`;
    });
    $('prntTable').innerHTML = `<table class="drt"><thead><tr><th>Well</th><th>플라크 수</th><th>판정</th><th>평균 동의율</th><th>대조군</th><th>희석배수</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }
  $('prntTable').addEventListener('change', (e) => {
    const tr = e.target.closest('tr[data-k]'); if (!tr) return;
    const k = tr.dataset.k, m = S.meta.get(k) ?? { dilution: null, isControl: false };
    if (e.target.classList.contains('pControl')) m.isControl = e.target.checked;
    if (e.target.classList.contains('pDilution')) { const v = e.target.value.trim(); m.dilution = v === '' ? null : Number(v); }
    S.meta.set(k, m); renderTable();
  });
  $('prntCalcPrnt').addEventListener('click', () => {
    const msg = $('prntPrntMsg');
    const controls = [...S.meta.entries()].filter(([, m]) => m.isControl).map(([k]) => S.results.get(k)?.count).filter((c) => Number.isFinite(c));
    if (!controls.length) { msg.className = 'pberr'; msg.textContent = '먼저 대조군(바이러스만, 항체 없음) 웰을 하나 이상 체크해 주세요.'; return; }
    S.controlMean = controls.reduce((a, b) => a + b, 0) / controls.length;
    const points = [...S.meta.entries()].filter(([, m]) => !m.isControl && m.dilution).map(([k, m]) => ({ dilution: m.dilution, count: S.results.get(k)?.count ?? 0 }));
    if (!points.length) { msg.className = 'pberr'; msg.textContent = '희석배수를 지정한 웰이 없어요.'; return; }
    S.prnt = prntInterpolate(points, S.controlMean, [50, 80, 90]);
    msg.className = 'note'; msg.textContent = `대조군 평균 ${S.controlMean.toFixed(1)}개로 계산했어요.`;
    $('prntPrntOut').innerHTML = Object.entries(S.prnt.results).map(([t, v]) => `<div><span>PRNT${t}</span><b>${v === null ? '계산 불가' : '×' + v.toFixed(1)}</b></div>`).join('');
  });

  // ---------- 보고서 (미리보기 · HWPX) ----------
  function canvasPng() {
    const dataUrl = canvas.toDataURL('image/png');
    return fetch(dataUrl).then((r) => r.arrayBuffer()).then((buf) => ({ png: new Uint8Array(buf), dataUrl, w: canvas.width, h: canvas.height }));
  }
  const baseName = () => (S.fileName.replace(/\.(jpg|jpeg|png|webp|heic)$/i, '') || 'PRNT').replace(/[\\/:*?"<>|]/g, '_');
  async function report() {
    if (!S.wells.length || !S.results.size) throw new Error('먼저 웰을 검출해 주세요');
    const wells = S.wells.map((w) => { const k = key(w.row, w.col), r = S.results.get(k) ?? { count: 0, judge: 'ok', confidence: 1 }, m = S.meta.get(k) ?? {}; return { row: w.row, col: w.col, count: r.count, judge: r.judge, confidence: r.confidence, dilution: m.dilution, isControl: m.isControl }; });
    const data = { wells, wellType: S.wellType, controlMean: S.controlMean, prnt: S.prnt, conditions: { stain: '크리스탈 바이올렛', minDiamMm: S.minDiamMm || null, channels: S.channels, totalRuns: S.lastTotalRuns,
      scaleNote: S.pxPerMm ? `1mm ≈ ${S.pxPerMm.toFixed(1)}px (${S.wellType}웰 표준 지름 ${STANDARD_WELL_DIAM_MM[S.wellType]}mm 기준 자동 환산, 자 사용 안 함)` : '웰 지름 환산 안 함',
      edgeExcludeNote: `웰 반지름의 ${(EDGE_EXCLUDE_FRAC * 100).toFixed(0)}%(면적 약 ${((1 - (1 - EDGE_EXCLUDE_FRAC) ** 2) * 100).toFixed(0)}%) — 벽 그림자·메니스커스 구간 제외` } };
    const images = { plate: await canvasPng() };
    const model = buildModel(data, { fileName: S.fileName, version: VERSION, program: APP_INFO.name, images });
    return { model, images, pages: renderPages(model, images), name: baseName() };
  }
  async function exportHwpx(nameOverride) {
    const r = await report();
    const blob = await buildHwpx(r.model, r.images, { JSZip: window.JSZip, program: APP_INFO.name });
    saveBlob(blob, `${(nameOverride || r.name).replace(/[\\/:*?"<>|]/g, '_')}_PRNT_결과서.hwpx`);
  }

  // ---------- 임시저장(이 브라우저에만, localStorage) — 보정 중인 사진을 이어서 할 수 있게 ----------
  const DRAFT_KEY = 'prnt.records.v1';
  function loadDrafts() { try { const a = JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
  function saveDrafts(arr) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(arr)); } catch { /* 저장 공간 부족 등은 무시 */ } }
  function fmtTime(iso) {
    const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function collectSnapshot() {
    return {
      fileName: S.fileName, wellType: S.wellType, channels: S.channels, minDiamMm: S.minDiamMm, swapRC: S.swapRC, pxPerMm: S.pxPerMm,
      wells: S.wells, results: [...S.results.entries()], meta: [...S.meta.entries()],
      img: base.toDataURL('image/jpeg', 0.82),
    };
  }
  function loadImageForDraft(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        S.img = img; S.w = img.naturalWidth; S.h = img.naturalHeight;
        canvas.width = S.w; canvas.height = S.h; base.width = S.w; base.height = S.h;
        baseCtx.drawImage(S.img, 0, 0, S.w, S.h);
        resolve();
      };
      img.onerror = reject; img.src = dataUrl;
    });
  }
  async function applySnapshot(data) {
    await loadImageForDraft(data.img);
    S.fileName = data.fileName || ''; S.wellType = data.wellType ?? 12; S.channels = data.channels ?? ['green', 'invSat'];
    S.minDiamMm = data.minDiamMm ?? ''; S.swapRC = !!data.swapRC; S.pxPerMm = data.pxPerMm ?? null;
    S.wells = data.wells ?? []; S.results = new Map(data.results ?? []); S.meta = new Map(data.meta ?? []);
    $('prntWellType').value = String(S.wellType);
    $('prntMinDiam').value = S.minDiamMm;
    $('prntSwapRC').checked = S.swapRC;
    $('prntChannels').querySelectorAll('input[type=checkbox]').forEach((c) => { c.checked = S.channels.includes(c.value); });
    $('prntMsg').className = 'note'; $('prntMsg').textContent = `${S.fileName || '임시저장된 사진'} — 이 컴퓨터의 브라우저 안에서만 읽어요.`;
    $('prntBody').hidden = false; $('prntDeletePhoto').hidden = false;
    drawBase(); drawOverlay(); renderTable();
  }
  function renderDraftList() {
    const host = $('prntRecordList');
    const list = loadDrafts().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    if (!list.length) { host.innerHTML = '<p class="logrec-empty">아직 임시저장한 사진이 없어요.</p>'; return; }
    host.innerHTML = list.map((rec) => {
      const n = rec.data.wells?.length ? `웰 ${rec.data.wells.length}개 · 결과 ${rec.data.results?.length ?? 0}개` : '웰 미검출';
      return `
      <div class="logrec-item${rec.id === activeDraftId ? ' on' : ''}" data-open="${esc(rec.id)}" role="button" tabindex="0">
        <div class="lr-main">
          <div class="lr-title">${esc(rec.data.fileName || '(이름 없음)')}</div>
          <div class="lr-sub">마지막 저장 ${fmtTime(rec.updatedAt)}</div>
        </div>
        <span class="lr-badge">${esc(n)}</span>
        <button type="button" class="lr-del" data-del="${esc(rec.id)}" title="목록에서 삭제">✕</button>
      </div>`;
    }).join('');
  }
  function saveDraft() {
    const drafts = loadDrafts();
    const now = new Date().toISOString();
    const data = collectSnapshot();
    if (activeDraftId) {
      const rec = drafts.find((r) => r.id === activeDraftId);
      if (rec) { rec.data = data; rec.updatedAt = now; } else drafts.push({ id: activeDraftId, data, updatedAt: now });
    } else {
      activeDraftId = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      drafts.push({ id: activeDraftId, data, updatedAt: now });
    }
    saveDrafts(drafts); renderDraftList();
    $('prntMsg').className = 'note'; $('prntMsg').textContent = '💾 임시저장했어요. 목록에서 눌러 이어서 보정할 수 있어요.';
  }
  async function openDraft(id) {
    const rec = loadDrafts().find((r) => r.id === id); if (!rec) return;
    activeDraftId = id;
    await applySnapshot(rec.data);
    renderDraftList();
  }
  function removeDraft(id) {
    saveDrafts(loadDrafts().filter((r) => r.id !== id));
    if (activeDraftId === id) activeDraftId = null;
    renderDraftList();
  }
  renderDraftList();
  $('prntSaveDraft').addEventListener('click', () => { if (!S.img) { $('prntMsg').className = 'pberr'; $('prntMsg').textContent = '먼저 사진을 올려 주세요.'; return; } saveDraft(); });
  $('prntNewDraft').addEventListener('click', () => { activeDraftId = null; deletePhoto(); renderDraftList(); });
  $('prntRecordList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); if (confirm('이 임시저장을 지울까요? 되돌릴 수 없어요.')) removeDraft(del.dataset.del); return; }
    const open = e.target.closest('[data-open]');
    if (open) openDraft(open.dataset.open);
  });

  // ---------- 모델 학습용 영구 제공(선택, 로그인 필요) ----------
  if (!trainAvailable()) { $('prntSubmitTraining').closest('section').hidden = true; }
  $('prntSubmitTraining').addEventListener('click', async () => {
    const msg = $('prntTrainMsg');
    if (!S.wells.length || !S.results.size) { msg.className = 'pberr'; msg.textContent = '먼저 웰을 검출(또는 보정)해 주세요.'; return; }
    if (!confirm('이 플레이트 사진과 보정된 점 좌표를 모델 학습용으로 영구 제공할까요? 검체명·파일명 등은 빼고 올라가고, 나중에 되돌릴 수 없어요.')) return;
    msg.className = 'note'; msg.textContent = '올리는 중…';
    try {
      const wells = S.wells.map((w) => ({ row: w.row, col: w.col, r: w.r }));
      const blobsByWell = [...S.results.entries()].map(([k, r]) => { const [row, col] = k.split(',').map(Number); return { row, col, points: r.blobs.map((b) => ({ cx: b.cx, cy: b.cy, area: b.area, manual: !!b.manual })) }; });
      const blob = await new Promise((resolve, reject) => base.toBlob((b) => (b ? resolve(b) : reject(new Error('사진 변환 실패'))), 'image/jpeg', 0.9));
      await submitTrainingSample({ wellType: S.wellType, pxPerMm: S.pxPerMm, wells, blobsByWell }, blob);
      msg.className = 'note'; msg.textContent = '✅ 고마워요! 모델 학습용으로 영구 제공했어요.';
    } catch (e) { msg.className = 'pberr'; msg.textContent = '제공 실패: ' + e.message; }
  });

  return { report, exportHwpx, loadImage, name: () => baseName(), has: () => S.wells.length > 0 && S.results.size > 0 };
}
