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
const { getFirestore, collection, onSnapshot, doc, updateDoc, deleteDoc, addDoc, getDocs, deleteField, query, where, serverTimestamp } = fsMod;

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
let teamsUnsub = null;
let teams = []; // { id, name }
let lastUsers = [];
function teamSelect(u) {
  const opts = ['<option value="">미배정</option>', ...teams.map((t) => `<option value="${esc(t.id)}"${u.teamId === t.id ? ' selected' : ''}>${esc(t.name)}</option>`)];
  return `<select data-team style="max-width:130px">${opts.join('')}</select>`;
}
function toolBoxes(u, forPending) {
  if (ADMIN_EMAILS.includes(u.email)) return '<span style="color:#8aa0a8">전체(관리자)</span>';
  const cur = Array.isArray(u.tools) ? u.tools : TOOL_KEYS; // 권한 항목이 없는 예전 계정은 전부 허용 상태
  return TOOLS.map((t) => `<label style="display:inline-block;margin:0 8px 2px 0;white-space:nowrap;font-size:12px"><input type="checkbox" data-tool="${t.key}"${cur.includes(t.key) ? ' checked' : ''}> ${esc(t.label)}</label>`).join('');
}
function row(id, u, forPending) {
  const tr = document.createElement('tr');
  const badge = `<span class="badge ${u.status}">${u.status === 'approved' ? '승인' : u.status === 'rejected' ? '거부' : '대기'}</span>`;
  if (forPending) {
    tr.innerHTML = `<td>${esc(u.email)}</td><td>${esc(u.name || '-')}</td><td>${esc(u.affiliation || '-')}</td><td>${fmtDate(u.requestedAt)}</td><td>${toolBoxes(u, true)}</td><td>${teamSelect(u)}</td>
      <td><button class="btn ok" data-act="approve">승인</button><button class="btn no" data-act="reject">거부</button></td>`;
  } else {
    tr.innerHTML = `<td>${esc(u.email)}</td><td>${esc(u.name || '-')}</td><td>${esc(u.affiliation || '-')}</td><td>${badge}</td><td>${u.status === 'approved' ? toolBoxes(u, false) : ''}</td><td>${teamSelect(u)}</td>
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
  const teamSel = tr.querySelector('select[data-team]');
  if (teamSel && !forPending) {
    teamSel.onchange = async () => {
      try { await updateDoc(doc(db, 'users', id), { teamId: teamSel.value || deleteField() }); } catch (e) { alert('팀 저장에 실패했어요: ' + (e && e.message ? e.message : e)); }
    };
  }
  tr.querySelectorAll('button').forEach((btn) => {
    btn.onclick = async () => {
      const act = btn.dataset.act;
      try {
        if (act === 'approve') {
          await updateDoc(doc(db, 'users', id), { status: 'approved', tools: pickedTools(), ...(teamSel && teamSel.value ? { teamId: teamSel.value } : {}), approvedAt: serverTimestamp(), approvedBy: auth.currentUser.email });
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
  lastUsers = list;
  if (typeof renderTeams === 'function' && $('teamList')) renderTeams();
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


// ---------- 팀 관리 ----------
function fmtDT(v) { const d = v ? new Date(v) : null; return d && !isNaN(d) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '-'; }
function renderTeams() {
  const host = $('teamList');
  if (!teams.length) { host.innerHTML = '<div class="empty">아직 팀이 없어요.</div>'; return; }
  host.innerHTML = teams.map((t) => {
    const members = lastUsers.filter((u) => u.teamId === t.id);
    return `<div style="border:1px solid #e3edf0;border-radius:10px;padding:10px 12px;margin-bottom:8px" data-tid="${esc(t.id)}">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b>${esc(t.name)}</b><span style="color:#5c7680;font-size:12.5px">팀원 ${members.length}명${members.length ? ': ' + members.map((m) => esc(m.name || m.email)).join(', ') : ''}</span>
        <span style="margin-left:auto"><button class="btn no" data-tact="view">기록 보기</button><button class="btn no" data-tact="rename">이름 바꾸기</button><button class="btn del" data-tact="del">삭제</button></span></div>
      <div class="tview" style="font-size:12.5px;margin-top:8px;display:none"></div></div>`;
  }).join('');
}
$('teamList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-tact]'); if (!b) return;
  const box = b.closest('[data-tid]'), tid = box.dataset.tid, t = teams.find((x) => x.id === tid); if (!t) return;
  try {
    if (b.dataset.tact === 'rename') {
      const n = (prompt('새 팀 이름', t.name) || '').trim(); if (n && n !== t.name) await updateDoc(doc(db, 'teams', tid), { name: n.slice(0, 40) });
    } else if (b.dataset.tact === 'del') {
      if (!confirm(`'${t.name}' 팀을 삭제할까요? 팀원은 "미배정"이 되고, 이 팀에 저장된 임시저장·기록도 더는 못 봐요.`)) return;
      for (const u of lastUsers.filter((x) => x.teamId === tid)) await updateDoc(doc(db, 'users', u.id), { teamId: deleteField() });
      for (const sub of ['labRecords', 'qcDrafts']) { const snap = await getDocs(collection(db, 'teams', tid, sub)); for (const d of snap.docs) await deleteDoc(d.ref); }
      await deleteDoc(doc(db, 'teams', tid));
    } else if (b.dataset.tact === 'view') {
      const v = box.querySelector('.tview');
      if (v.style.display === 'block') { v.style.display = 'none'; return; }
      v.style.display = 'block'; v.textContent = '불러오는 중…';
      const rows = [];
      for (const [sub, label] of [['labRecords', '검사일지'], ['qcDrafts', '내부정도관리']]) {
        const snap = await getDocs(collection(db, 'teams', tid, sub));
        snap.forEach((d) => { const x = d.data(); rows.push({ label: x.kind ? `${label}(${x.kind})` : label, owner: x.ownerName || '-', at: x.updatedAt }); });
      }
      rows.sort((a, b2) => (b2.at || '').localeCompare(a.at || ''));
      v.innerHTML = rows.length ? `<table><thead><tr><th>종류</th><th>저장한 사람</th><th>마지막 저장</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.label)}</td><td>${esc(r.owner)}</td><td>${esc(fmtDT(r.at))}</td></tr>`).join('')}</tbody></table>` : '<span style="color:#8aa0a8">이 팀에 저장된 기록이 아직 없어요.</span>';
    }
  } catch (err) { alert('처리에 실패했어요: ' + (err && err.message ? err.message : err)); }
});
$('teamAdd').onclick = async () => {
  const n = $('teamName').value.trim(); if (!n) return;
  try { await addDoc(collection(db, 'teams'), { name: n.slice(0, 40), createdAt: serverTimestamp() }); $('teamName').value = ''; }
  catch (e) { alert('팀을 만들지 못했어요: ' + (e && e.message ? e.message : e)); }
};
onAuthStateChanged(auth, (user) => {
  if (teamsUnsub) { teamsUnsub(); teamsUnsub = null; }
  if (!user || !ADMIN_EMAILS.includes(user.email)) return;
  teamsUnsub = onSnapshot(collection(db, 'teams'), (snap) => {
    teams = snap.docs.map((d) => ({ id: d.id, name: d.data().name || '(이름 없음)' })).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    renderTeams(); renderUsers(lastUsers);
  }, (err) => console.warn('팀 목록을 불러오지 못했어요:', err));
});
