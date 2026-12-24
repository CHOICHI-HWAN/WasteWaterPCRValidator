// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 관리자 승인 페이지. jihyunenim@gmail.com, c.mario8609@gmail.com만 접근 가능(화면은 안내용이고,
// 실제 접근 제어는 Firestore Security Rules의 isAdmin()이 맡는다).

const ADMIN_EMAILS = ['jihyunenim@gmail.com', 'c.mario8609@gmail.com'];

const [{ firebaseConfig }, appMod, authMod, fsMod] = await Promise.all([
  import('./firebase-config.js'),
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
  import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'),
]);
const { initializeApp, getApps, getApp } = appMod;
const { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } = authMod;
const { getFirestore, collection, onSnapshot, doc, updateDoc, deleteDoc, serverTimestamp } = fsMod;

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

import { TOOLS, TOOL_KEYS } from './tools.js';
const $ = (id) => document.getElementById(id);
let unsub = null;

$('loginBtn').onclick = async () => {
  $('gateMsg').textContent = '';
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    $('gateMsg').textContent = '로그인에 실패했어요: ' + (e && e.message ? e.message : e);
  }
};
$('logoutBtn').onclick = () => signOut(auth);

function fmtDate(ts) {
  if (!ts || !ts.toDate) return '-';
  const d = ts.toDate();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toolBoxes(u, forPending) {
  if (ADMIN_EMAILS.includes(u.email)) return '<span style="color:#8aa0a8">전체(관리자)</span>';
  const cur = Array.isArray(u.tools) ? u.tools : TOOL_KEYS; // 권한 항목이 없는 예전 계정은 전부 허용 상태
  return TOOLS.map((t) => `<label style="display:inline-block;margin:0 8px 2px 0;white-space:nowrap;font-size:12px"><input type="checkbox" data-tool="${t.key}"${cur.includes(t.key) ? ' checked' : ''}> ${esc(t.label)}</label>`).join('');
}
function row(id, u, forPending) {
  const tr = document.createElement('tr');
  const badge = `<span class="badge ${u.status}">${u.status === 'approved' ? '승인' : u.status === 'rejected' ? '거부' : '대기'}</span>`;
  if (forPending) {
    tr.innerHTML = `<td>${esc(u.email)}</td><td>${esc(u.name || '-')}</td><td>${esc(u.affiliation || '-')}</td><td>${fmtDate(u.requestedAt)}</td><td>${toolBoxes(u, true)}</td>
      <td><button class="btn ok" data-act="approve">승인</button><button class="btn no" data-act="reject">거부</button></td>`;
  } else {
    tr.innerHTML = `<td>${esc(u.email)}</td><td>${esc(u.name || '-')}</td><td>${esc(u.affiliation || '-')}</td><td>${badge}</td><td>${u.status === 'approved' ? toolBoxes(u, false) : ''}</td>
      <td><button class="btn del" data-act="delete">삭제</button></td>`;
  }
  const pickedTools = () => [...tr.querySelectorAll('input[data-tool]:checked')].map((c) => c.dataset.tool);
  if (!forPending) {
    tr.querySelectorAll('input[data-tool]').forEach((cb) => {
      cb.onchange = async () => {
        try { await updateDoc(doc(db, 'users', id), { tools: pickedTools() }); } catch (e) { cb.checked = !cb.checked; alert('권한 저장에 실패했어요: ' + (e && e.message ? e.message : e)); }
      };
    });
  }
  tr.querySelectorAll('button').forEach((btn) => {
    btn.onclick = async () => {
      const act = btn.dataset.act;
      try {
        if (act === 'approve') {
          await updateDoc(doc(db, 'users', id), { status: 'approved', tools: pickedTools(), approvedAt: serverTimestamp(), approvedBy: auth.currentUser.email });
        } else if (act === 'reject') {
          await updateDoc(doc(db, 'users', id), { status: 'rejected', approvedAt: serverTimestamp(), approvedBy: auth.currentUser.email });
        } else if (act === 'delete') {
          if (confirm(`${u.email} 계정 기록을 삭제할까요?`)) await deleteDoc(doc(db, 'users', id));
        }
      } catch (e) {
        alert('처리에 실패했어요: ' + (e && e.message ? e.message : e));
      }
    };
  });
  return tr;
}

function renderUsers(list) {
  const pendingBody = document.querySelector('#pendingTbl tbody');
  const allBody = document.querySelector('#allTbl tbody');
  pendingBody.innerHTML = '';
  allBody.innerHTML = '';
  const pending = list.filter((u) => u.status === 'pending');
  $('pendingEmpty').style.display = pending.length ? 'none' : '';
  pending.forEach((u) => pendingBody.appendChild(row(u.id, u, true)));
  list.forEach((u) => allBody.appendChild(row(u.id, u, false)));
}

onAuthStateChanged(auth, (user) => {
  if (unsub) { unsub(); unsub = null; }
  if (!user) {
    $('gate').style.display = '';
    $('hdr').style.display = 'none';
    $('main').style.display = 'none';
    return;
  }
  if (!ADMIN_EMAILS.includes(user.email)) {
    $('gateMsg').textContent = `${user.email} 계정은 관리자가 아니에요.`;
    signOut(auth);
    return;
  }
  $('gate').style.display = 'none';
  $('hdr').style.display = '';
  $('main').style.display = '';
  $('meEmail').textContent = user.email;

  unsub = onSnapshot(
    collection(db, 'users'),
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderUsers(list);
    },
    (err) => {
      alert('목록을 불러오지 못했어요: ' + (err && err.message ? err.message : err));
    }
  );
});
