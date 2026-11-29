// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// "배치 바꾸기"를 켜면 각 탭의 카드(섹션)마다 오른쪽 위에 드래그 손잡이(⠿)가 생기고, 눌러서 위아래로
// 끌면 순서를 바꿀 수 있다. 데스크톱(키보드가 있는 환경)에서는 "배치 바꾸기"를 켜지 않아도 Alt를 누른 채
// 카드 아무 곳이나 눌러서 바로 끌 수 있다(빠른 길). 마우스와 터치 둘 다 되게 HTML5 드래그앤드롭 대신
// 포인터 이벤트로 직접 구현했다(안드로이드 등 터치 기기에서 네이티브 draggable은 잘 안 먹는다). 순서는
// 브라우저(localStorage)에 저장돼 다음에 열어도 그대로 유지된다. 어느 칸에 어떤 카드가 있었는지는
// 저장하지 않는다 — 그냥 "그 탭 안에서 몇 번째였는지"만 기억하므로, 나중에 카드 구성이 바뀌어도(추가/삭제)
// 조용히 무시될 뿐 고장나지 않는다.

const KEY = (containerId) => `hl_order_${containerId}`;

function directChildren(container) {
  return [...container.children].filter((el) => el.nodeType === 1);
}

function applySavedOrder(container) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(KEY(container.id)) || 'null'); } catch { saved = null; }
  if (!Array.isArray(saved) || !saved.length) return;
  const kids = directChildren(container);
  const byId = new Map(kids.map((k) => [k.dataset.roid, k]));
  for (const id of saved) { const el = byId.get(id); if (el) container.appendChild(el); }
}

function saveOrder(container) {
  const ids = directChildren(container).map((c) => c.dataset.roid).filter(Boolean);
  try { localStorage.setItem(KEY(container.id), JSON.stringify(ids)); } catch { /* 저장 공간이 없으면 조용히 무시 */ }
}

function addHandle(el) {
  el.classList.add('reorder-host');
  if (el.querySelector(':scope > .reorder-handle')) return;
  const h = document.createElement('span');
  h.className = 'reorder-handle';
  h.title = '드래그해서 순서 바꾸기';
  h.textContent = '⠿';
  // 맨 앞에 끼워 넣지 않고 끝에 붙인다 — <details>의 <summary>처럼 "첫 자식이어야 하는" 특수한 구조를
  // 건드리지 않기 위해서(화면 위치는 absolute라 DOM 순서와 무관하게 오른쪽 위에 그대로 보인다).
  el.appendChild(h);
  return h;
}

// 세로로 끄는 동안, 지금 포인터 y 위치가 몇 번째 카드 자리에 해당하는지 구한다.
function siblingAt(container, dragEl, y) {
  const kids = directChildren(container).filter((k) => k !== dragEl);
  for (const k of kids) {
    const box = k.getBoundingClientRect();
    if (y < box.top + box.height / 2) return k;
  }
  return null;
}

function wireDrag(container, el, handle) {
  let dragging = false, startY = 0, grip = null;

  function start(e) {
    e.preventDefault();
    dragging = true;
    grip = e.currentTarget;
    startY = e.clientY;
    el.classList.add('dragging');
    el.style.position = 'relative';
    el.style.zIndex = '20';
    try { grip.setPointerCapture(e.pointerId); } catch { /* 일부 브라우저엔 없음 */ }
  }
  function move(e) {
    if (!dragging) return;
    const dy = e.clientY - startY;
    el.style.transform = `translateY(${dy}px)`;
    const before = siblingAt(container, el, e.clientY);
    for (const k of directChildren(container)) k.classList.remove('drag-over-before', 'drag-over-after');
    if (before) before.classList.add('drag-over-before');
    else { const last = directChildren(container).filter((k) => k !== el).pop(); last?.classList.add('drag-over-after'); }
  }
  function finish(e) {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    el.style.transform = ''; el.style.zIndex = '';
    const before = siblingAt(container, el, e.clientY ?? startY);
    for (const k of directChildren(container)) k.classList.remove('drag-over-before', 'drag-over-after');
    if (before) container.insertBefore(el, before); else container.appendChild(el);
    saveOrder(container);
  }

  // 길 1: "배치 바꾸기"를 켠 상태에서 손잡이(⠿)를 끌기.
  handle.addEventListener('pointerdown', (e) => {
    if (!document.body.classList.contains('reorderOn')) return;
    start(e);
  });
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);

  // 길 2: 빠른 길 — Alt를 누른 채 카드 아무 곳이나 눌러서 바로 끌기("배치 바꾸기"를 켜지 않아도 됨).
  // 폼 요소(입력칸·버튼·셀렉트 등) 위에서는 평소대로 동작하게 비켜 준다.
  el.addEventListener('pointerdown', (e) => {
    if (!e.altKey) return;
    if (e.target.closest('input, textarea, select, button, a, [contenteditable]')) return;
    start(e);
  });
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
}

// Alt를 누르고 있는 동안 몸체에 클래스를 달아, 카드를 끌 수 있다는 걸 커서(cursor:grab)로 알려 준다.
let altDown = false;
function setAltHint(on) {
  if (on === altDown) return;
  altDown = on;
  document.body.classList.toggle('altDragHint', on);
}
window.addEventListener('keydown', (e) => { if (e.key === 'Alt') setAltHint(true); });
window.addEventListener('keyup', (e) => { if (e.key === 'Alt') setAltHint(false); });
window.addEventListener('blur', () => setAltHint(false));

// containerIds: 순서를 바꿀 수 있게 할 컨테이너들의 id 목록. 각 컨테이너의 "바로 아래 자식 요소들"이
// 하나의 카드로 취급된다(안의 버튼·입력칸 등은 그대로 두고, 카드 통째로만 움직인다).
export function initReorder(containerIds) {
  const containers = containerIds.map((id) => document.getElementById(id)).filter(Boolean);
  for (const container of containers) {
    directChildren(container).forEach((el, i) => {
      if (!el.dataset.roid) el.dataset.roid = `${container.id}-${i}`;
      const handle = addHandle(el);
      if (handle) wireDrag(container, el, handle);
    });
    applySavedOrder(container);
  }
}
