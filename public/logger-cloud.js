// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// LabLoger 기록을 로그인한 사람의 Firestore(users/{uid}/labRecords)에 백업한다(최선 노력, 실패해도 조용히 무시 — 로컬 저장이 항상 우선).
// Tauri 앱(로그인 게이트 없음)에서는 아예 쓰지 않는다. 30일이 지난 기록은 불러올 때 지운다(+ Firebase 콘솔에서 TTL 정책을 켜 두면 서버 쪽에서도 자동으로 지워진다).

import { firebaseConfig } from './firebase-config.js';

const TTL_DAYS = 30;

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
  } catch (e) { console.warn('LabLoger 클라우드 연결 실패(오프라인이면 정상 — 이 기기에는 그대로 저장됨):', e); return null; }
}

export async function pushRecord(rec) {
  const id = await uid();
  if (!id) return;
  try {
    const { db, fs } = await mods();
    await fs.setDoc(fs.doc(db, 'users', id, 'labRecords', rec.id), {
      data: rec.data,
      updatedAt: rec.updatedAt,
      expireAt: new Date(Date.parse(rec.updatedAt) + TTL_DAYS * 86400000),
    });
  } catch (e) { console.warn('LabLoger 클라우드 백업 실패(이 기기에는 저장됨):', e); }
}

export async function deleteRecordRemote(id) {
  const uidv = await uid();
  if (!uidv) return;
  try {
    const { db, fs } = await mods();
    await fs.deleteDoc(fs.doc(db, 'users', uidv, 'labRecords', id));
  } catch (e) { console.warn('LabLoger 클라우드 삭제 실패:', e); }
}

export async function pullRecords() {
  const id = await uid();
  if (!id) return [];
  try {
    const { db, fs } = await mods();
    const snap = await fs.getDocs(fs.collection(db, 'users', id, 'labRecords'));
    const now = Date.now();
    const out = [];
    snap.forEach((d) => {
      const v = d.data();
      const expMs = v.expireAt?.toMillis ? v.expireAt.toMillis() : Date.parse(v.expireAt);
      if (Number.isFinite(expMs) && expMs < now) { fs.deleteDoc(d.ref).catch(() => {}); return; }
      out.push({ id: d.id, data: v.data, updatedAt: v.updatedAt });
    });
    return out;
  } catch (e) { console.warn('LabLoger 클라우드 목록 불러오기 실패:', e); return []; }
}
