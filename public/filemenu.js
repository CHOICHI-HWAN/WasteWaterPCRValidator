// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 상단 메뉴바(파일 · 도움말). "파일 > 열기"는 File System Access API(window.showOpenFilePicker)가 있으면
// 그걸 써서 "최근 파일 목록"에서 다시 고르지 않고 바로 재열기할 수 있게 하고(핸들을 IndexedDB에 저장),
// 없는 브라우저(예: Firefox)에서는 평범한 <input type=file>로 자동으로 물러난다 — 그런 경우 "최근 파일"은
// 이름만 기억하고, 누르면 다시 골라 달라고 안내한다. 확장자로 파일 종류(.hwpx/.eds/사진)를 가늠해 onFile에
// 같이 넘긴다 — 어느 탭으로 보낼지는 호출한 쪽(app.js)이 정한다.

const DB_NAME = 'hl_files', STORE = 'recent', MAX_RECENT = 8;
const hasPicker = typeof window.showOpenFilePicker === 'function';

function inferKind(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'hwpx') return 'hwpx';
  if (ext === 'eds') return 'eds';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image';
  return 'unknown';
}
const KIND_LABEL = { hwpx: '📄 HWPX', eds: '🧫 .eds', image: '📷 사진', unknown: '파일' };
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function dbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function dbRun(mode, fn) {
  const db = await dbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode), store = tx.objectStore(STORE);
    const out = fn(store);
    tx.oncomplete = () => resolve(out?.result ?? out);
    tx.onerror = () => reject(tx.error);
  });
}
async function dbAll() { return dbRun('readonly', (s) => { const r = s.getAll(); return new Promise((res) => { r.onsuccess = () => res(r.result); }); }).then((p) => p); }
async function dbAdd(rec) { return dbRun('readwrite', (s) => s.add(rec)); }
async function dbDelete(id) { return dbRun('readwrite', (s) => s.delete(id)); }
async function dbClear() { return dbRun('readwrite', (s) => s.clear()); }

async function recordRecent({ name, kind, handle }) {
  try {
    let list = await dbAll();
    // 같은 이름 중복은 지우고 맨 위로 — 목록이 "최근에 연 것들"을 그대로 보여주게.
    const dup = list.filter((r) => r.name === name);
    for (const d of dup) await dbDelete(d.id);
    await dbAdd({ name, kind, handle: handle || null, addedAt: Date.now() });
    list = await dbAll();
    list.sort((a, b) => b.addedAt - a.addedAt);
    for (const old of list.slice(MAX_RECENT)) await dbDelete(old.id);
  } catch { /* IndexedDB를 못 쓰는 환경이면 조용히 "최근 파일" 없이 넘어간다 */ }
}
async function listRecent() {
  try { const list = await dbAll(); list.sort((a, b) => b.addedAt - a.addedAt); return list; }
  catch { return []; }
}

const PICKER_TYPES = [
  { description: 'HWPX 결과서', accept: { 'application/octet-stream': ['.hwpx'] } },
  { description: '.eds 결과 파일', accept: { 'application/octet-stream': ['.eds'] } },
  { description: '사진', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'] } },
];

function relTime(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return new Date(ms).toLocaleDateString('ko-KR');
}

export function initFileMenu({ $, onFile, onSave, onSaveAs, onHowTo, onAbout }) {
  const items = [...document.querySelectorAll('.mbar-item')];
  function closeAll(except) {
    for (const it of items) if (it !== except) it.classList.remove('open');
    document.querySelectorAll('.mbar-sub.open').forEach((s) => { if (s !== except) s.classList.remove('open'); });
  }
  for (const it of items) {
    const btn = it.querySelector(':scope > .mbar-btn');
    btn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !it.classList.contains('open');
      closeAll();
      it.classList.toggle('open', willOpen);
      btn.setAttribute('aria-expanded', String(willOpen));
    });
  }
  const recentWrap = $('mbRecentWrap');
  $('mbRecentBtn').addEventListener('click', async (e) => {
    e.stopPropagation();
    const willOpen = !recentWrap.classList.contains('open');
    document.querySelectorAll('.mbar-sub.open').forEach((s) => s.classList.remove('open'));
    if (willOpen) { await renderRecent(); recentWrap.classList.add('open'); }
  });
  document.addEventListener('click', () => closeAll());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAll(); });

  async function renderRecent() {
    const box = $('mbRecentMenu');
    const list = await listRecent();
    if (!list.length) { box.innerHTML = '<div class="mbar-empty">최근에 연 파일이 없어요</div>'; return; }
    box.innerHTML = list.map((r) => `<button role="menuitem" class="mbar-recent-item" type="button" data-id="${r.id}">${esc(KIND_LABEL[r.kind] || r.kind)} · ${esc(r.name)}<small>${r.handle ? '바로 다시 열기' : '다시 선택 필요'} · ${esc(relTime(r.addedAt))}</small></button>`).join('')
      + '<div class="mbar-sep"></div><button role="menuitem" class="mbar-recent-clear" type="button" id="mbRecentClear">🧹 목록 지우기</button>';
    box.querySelectorAll('button[data-id]').forEach((b) => b.addEventListener('click', async () => {
      closeAll();
      const rec = list.find((r) => String(r.id) === b.dataset.id);
      if (!rec) return;
      if (rec.handle) {
        try {
          if ((await rec.handle.queryPermission({ mode: 'read' })) !== 'granted') {
            if ((await rec.handle.requestPermission({ mode: 'read' })) !== 'granted') throw new Error('권한이 거부됐어요');
          }
          const file = await rec.handle.getFile();
          onFile?.(file, inferKind(file.name));
          recordRecent({ name: file.name, kind: inferKind(file.name), handle: rec.handle });
          return;
        } catch (err) { alert(`"${rec.name}"을 다시 열지 못했어요(파일이 옮겨졌거나 권한이 없어요): ${err.message}\n파일 선택 창을 열게요.`); }
      } else {
        alert(`"${rec.name}"은 브라우저 제한으로 자동으로 다시 열 수 없어요. 같은 파일을 다시 선택해 주세요.`);
      }
      openPicker();
    }));
    box.querySelector('#mbRecentClear')?.addEventListener('click', async () => { closeAll(); await dbClear(); });
  }

  async function openPicker() {
    if (hasPicker) {
      try {
        const [handle] = await window.showOpenFilePicker({ types: PICKER_TYPES, excludeAcceptAllOption: false, multiple: false });
        const file = await handle.getFile();
        onFile?.(file, inferKind(file.name));
        recordRecent({ name: file.name, kind: inferKind(file.name), handle });
      } catch (e) { if (e?.name !== 'AbortError') console.error(e); }
      return;
    }
    $('mbFileInput').click();
  }
  $('mbFileInput').addEventListener('change', (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    onFile?.(file, inferKind(file.name));
    recordRecent({ name: file.name, kind: inferKind(file.name), handle: null });
  });
  $('mbOpen').addEventListener('click', () => { closeAll(); openPicker(); });

  $('mbSave').addEventListener('click', () => { closeAll(); onSave?.(); });
  $('mbSaveAs').addEventListener('click', () => { closeAll(); onSaveAs?.(); });
  $('mbHowTo').addEventListener('click', () => { closeAll(); onHowTo?.(); });
  $('mbAbout').addEventListener('click', () => { closeAll(); onAbout?.(); });

  // "종료"는 데스크톱 앱(Tauri)에서만 의미가 있다 — 웹에서는 숨긴다(브라우저 탭을 JS로 닫을 수 없음).
  const T = window.__TAURI__;
  if (T?.window?.getCurrentWindow) {
    $('mbExit').hidden = false; $('mbExitSep').hidden = false;
    $('mbExit').addEventListener('click', () => { closeAll(); T.window.getCurrentWindow().close(); });
  }

  // 단축키: Ctrl/Cmd+O 열기, Ctrl/Cmd+S 저장, Ctrl/Cmd+Shift+S 다른 이름으로 저장.
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'o') { e.preventDefault(); closeAll(); openPicker(); }
    else if (k === 's') { e.preventDefault(); closeAll(); (e.shiftKey ? onSaveAs : onSave)?.(); }
  });
}
