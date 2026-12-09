// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// Probit 입력(농도·시행수·양성수 표, 단위, 신뢰구간 방식)을 로그인한 사람의 Firestore(users/{uid}/probitBackup/current)에
// 백업한다(최선 노력, 실패해도 조용히 무시 — 로컬 저장이 항상 우선). Tauri 앱(로그인 게이트 없음)에서는 아예 쓰지 않는다.
// 30일이 지난 백업은 불러올 때 지운다(+ Firebase 콘솔에서 TTL 정책을 켜 두면 서버 쪽에서도 자동으로 지워진다).
import { firebaseConfig } from './firebase-config.js';

const TTL_DAYS = 30;
const DOC_ID = 'current';

let modsPromise = null;
function mods() {
  if (!modsPromise) {
    modsPromise = Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'),
    ]).then(([appMod, authMod, fsMod]) => {
      const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(firebaseConfig);
      return { auth: authMod.getAuth(app), db: fsMod.getFirestore(app), fs: fsMod };
    }).catch((e) => { modsPromise = null; throw e; }); // 실패하면 캐시를 비워서, 네트워크가 돌아오면 다시 시도한다
  }
  return modsPromise;
}

export const available = () => !window.__TAURI__;

async function uid() {
  if (!available()) return null;
  try {
    const { auth } = await mods();
    return auth.currentUser?.uid ?? null;
  } catch (e) { console.warn('Probit 클라우드 연결 실패(오프라인이면 정상 — 이 기기에는 그대로 저장됨):', e); return null; }
}

export async function pushData(data) {
  const id = await uid();
  if (!id) return;
  try {
    const { db, fs } = await mods();
    const updatedAt = new Date().toISOString();
    await fs.setDoc(fs.doc(db, 'users', id, 'probitBackup', DOC_ID), {
      data, updatedAt, expireAt: new Date(Date.now() + TTL_DAYS * 86400000),
    });
  } catch (e) { console.warn('Probit 클라우드 백업 실패(이 기기에는 저장됨):', e); }
}

export async function pullData() {
  const id = await uid();
  if (!id) return null;
  try {
    const { db, fs } = await mods();
    const ref = fs.doc(db, 'users', id, 'probitBackup', DOC_ID);
    const snap = await fs.getDoc(ref);
    if (!snap.exists()) return null;
    const v = snap.data();
    const expMs = v.expireAt?.toMillis ? v.expireAt.toMillis() : Date.parse(v.expireAt);
    if (Number.isFinite(expMs) && expMs < Date.now()) { fs.deleteDoc(ref).catch(() => {}); return null; }
    return { data: v.data, updatedAt: v.updatedAt };
  } catch (e) { console.warn('Probit 클라우드 불러오기 실패:', e); return null; }
}
