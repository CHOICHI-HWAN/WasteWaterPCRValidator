// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 각 카드(섹션)와 사이드바 상자의 제목 옆에 "─/▸" 최소화 버튼을 달아, 지금 안 쓰는 카드는
// 제목만 남기고 접어 둘 수 있게 한다. 상태는 제목 글자를 키로 브라우저(localStorage)에 저장돼
// 다음에 열어도 유지된다. 카드 구성이 바뀌면(제목이 바뀐 카드) 조용히 기본(펼침) 상태로 돌아간다.

const KEY = (id) => `hl_min_${id}`;

function slug(text) {
  return text.trim().replace(/\s+/g, ' ');
}

function loadMin(id) {
  try { return localStorage.getItem(KEY(id)) === '1'; } catch { return false; }
}

function saveMin(id, min) {
  try {
    if (min) localStorage.setItem(KEY(id), '1');
    else localStorage.removeItem(KEY(id));
  } catch { /* 저장 공간이 없으면 조용히 무시 */ }
}

function setState(host, btn, min) {
  host.classList.toggle('mincard', min);
  btn.textContent = min ? '▸' : '─';
  btn.title = min ? '펼치기' : '최소화';
  btn.setAttribute('aria-expanded', String(!min));
}

function wire(host, header) {
  if (!header || header.querySelector(':scope > .min-handle')) return;
  const titleEl = header.tagName === 'H3' ? header : header.querySelector('h2, h3');
  const id = slug((titleEl || header).textContent);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'min-handle';
  const hint = header.querySelector(':scope > .hint');
  if (hint) header.insertBefore(btn, hint); else header.appendChild(btn);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setState(host, btn, !host.classList.contains('mincard'));
    saveMin(id, host.classList.contains('mincard'));
  });
  setState(host, btn, loadMin(id));
}

export function initMinimize() {
  for (const host of document.querySelectorAll('section.card')) {
    wire(host, host.querySelector(':scope > .chead'));
  }
  for (const host of document.querySelectorAll('.sbox')) {
    wire(host, host.querySelector(':scope > h3'));
  }
}
