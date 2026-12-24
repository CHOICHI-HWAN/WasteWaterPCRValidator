// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 로그인·승인 게이트. wwpcr.web.app(웹)에서만 동작 — 데스크톱·안드로이드(Tauri) 앱은 건너뛴다.
// 계정 정보(이메일·소속)는 Firestore에 저장되고, 계산 데이터는 여전히 서버에 저장되지 않는다.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ADMIN_EMAILS = ['jihyunenim@gmail.com', 'c.mario8609@gmail.com'];

// 이 사용자가 쓸 수 있는 도구 키 목록. null = 전부(관리자·데스크톱 앱·예전에 승인돼 권한 항목이 없는 계정).
function setTools(list, team) {
  window.__allowedTools = Array.isArray(list) ? list : null;
  window.__teamId = team?.id || null; window.__teamName = team?.name || '';
  window.dispatchEvent(new CustomEvent('authtools'));
}

function markReady() {
  document.body.classList.add('auth-ok');
}

if (window.__TAURI__) {
  setTools(null, null);
  markReady();
} else {
  init();
}

async function init() {
  const [{ firebaseConfig }, appMod, authMod, fsMod] = await Promise.all([
    import('./firebase-config.js'),
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'),
  ]);
  const { initializeApp, getApps, getApp } = appMod;
  const { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } = authMod;
  const { getFirestore, doc, setDoc, getDoc, onSnapshot, serverTimestamp } = fsMod;

  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);

  const gate = document.createElement('div');
  gate.id = 'authGate';
  document.body.appendChild(gate);

  let unsubDoc = null;

  function render(html) {
    gate.innerHTML = `<div class="box">${html}</div>`;
  }

  function renderSignedOut() {
    render(`
      <h1>Park&Choi Heavenly Lab</h1>
      <p>이용하려면 구글 계정으로 로그인하고, 관리자 승인을 받아야 해요.</p>
      <button class="gbtn" id="gSignIn">Google로 로그인</button>
    `);
    document.getElementById('gSignIn').onclick = async () => {
      try {
        await signInWithPopup(auth, new GoogleAuthProvider());
      } catch (e) {
        console.error(e);
        alert('로그인에 실패했어요: ' + (e && e.message ? e.message : e));
      }
    };
  }

  function renderNeedAffiliation(user) {
    render(`
      <h1>소속 입력</h1>
      <p>${esc(user.email)}<br>승인 요청을 위해 소속을 입력해 주세요.</p>
      <input class="txt" id="affInput" placeholder="예: OO대학교병원 진단검사의학과" />
      <button class="primary" id="affSubmit">승인 요청하기</button>
      <button class="linkbtn2" id="affSignOut">다른 계정으로 로그인</button>
    `);
    document.getElementById('affSubmit').onclick = async () => {
      const affiliation = document.getElementById('affInput').value.trim();
      if (!affiliation) { alert('소속을 입력해 주세요.'); return; }
      const isAdmin = ADMIN_EMAILS.includes(user.email);
      try {
        await setDoc(doc(db, 'users', user.uid), {
          email: user.email,
          name: user.displayName || '',
          affiliation,
          status: isAdmin ? 'approved' : 'pending',
          requestedAt: serverTimestamp(),
          ...(isAdmin ? { approvedAt: serverTimestamp(), approvedBy: 'self(admin)' } : {}),
        });
      } catch (e) {
        console.error(e);
        alert('요청 전송에 실패했어요: ' + (e && e.message ? e.message : e));
      }
    };
    document.getElementById('affSignOut').onclick = () => signOut(auth);
  }

  function renderPending() {
    render(`
      <span class="badge2 pending">승인 대기 중</span>
      <h1>관리자 승인을 기다리고 있어요</h1>
      <p>${auth.currentUser ? auth.currentUser.email : ''}<br>승인되면 자동으로 이용할 수 있어요.</p>
      <button class="linkbtn2" id="pendSignOut">로그아웃</button>
    `);
    document.getElementById('pendSignOut').onclick = () => signOut(auth);
  }

  function renderRejected() {
    render(`
      <span class="badge2 rejected">승인 거부됨</span>
      <h1>이용이 거부되었어요</h1>
      <p>문의가 필요하면 관리자에게 연락해 주세요.</p>
      <button class="linkbtn2" id="rejSignOut">로그아웃</button>
    `);
    document.getElementById('rejSignOut').onclick = () => signOut(auth);
  }

  onAuthStateChanged(auth, (user) => {
    if (unsubDoc) { unsubDoc(); unsubDoc = null; }
    gate.style.display = '';
    document.body.classList.remove('auth-ok');

    if (!user) {
      renderSignedOut();
      return;
    }

    const ref = doc(db, 'users', user.uid);
    unsubDoc = onSnapshot(
      ref,
      async (snap) => {
        if (!snap.exists()) {
          renderNeedAffiliation(user);
          return;
        }
        const status = snap.data().status;
        if (status === 'approved') {
          const tid = snap.data().teamId || null;
          let team = null;
          if (tid) { try { const t = await getDoc(doc(db, 'teams', tid)); team = { id: tid, name: t.exists() ? t.data().name || '' : '' }; } catch { team = { id: tid, name: '' }; } }
          setTools(ADMIN_EMAILS.includes(user.email) ? null : snap.data().tools, team);
          gate.style.display = 'none';
          markReady();
        } else if (status === 'rejected') {
          renderRejected();
        } else {
          renderPending();
        }
      },
      (err) => {
        console.error(err);
        render(`<h1>오류</h1><p>승인 정보를 불러오지 못했어요.<br>${esc(err && err.message ? err.message : err)}</p>
          <button class="linkbtn2" id="errSignOut">로그아웃</button>`);
        document.getElementById('errSignOut').onclick = () => signOut(auth);
      }
    );
  });
}
