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
    if (auth.authStateReady) await auth.authStateReady(); // 새로고침 직후 로그인 상태가 복원될 때까지 기다린다
    return auth.currentUser?.uid ?? null;
  } catch (e) { console.warn('LabLoger 클라우드 연결 실패(오프라인이면 정상 — 이 기기에는 그대로 저장됨):', e); return null; }
}

// 팀에 소속돼 있으면 teams/{팀}/labRecords(팀원 모두 읽고 씀), 아니면 본인 것(users/{uid}/labRecords)에 둔다.
const teamId = () => window.__teamId || null;
async function collRef(uidv) {
  const { db, fs } = await mods();
  return { db, fs, ref: (id) => (teamId() ? fs.doc(db, 'teams', teamId(), 'labRecords', id) : fs.doc(db, 'users', uidv, 'labRecords', id)) };
}

// Firestore는 배열 안의 배열(표 데이터)을 저장하지 못해서 글자(JSON)로 바꿔 저장하고, 읽을 때 되돌린다(예전 객체 문서도 읽힘).
const packData = (data) => JSON.stringify(data ?? {});
const unpackData = (v) => { if (typeof v !== 'string') return v ?? {}; try { return JSON.parse(v); } catch { return {}; } };

export async function pushRecord(rec) {
  const id = await uid();
  if (!id) return;
  try {
    const { fs, ref } = await collRef(id);
    const { auth } = await mods();
    await fs.setDoc(ref(rec.id), {
      data: packData(rec.data),
      updatedAt: rec.updatedAt,
      ...(teamId() ? { ownerUid: id, ownerName: auth.currentUser?.displayName || auth.currentUser?.email || '' } : {}),
      expireAt: new Date(Date.parse(rec.updatedAt) + TTL_DAYS * 86400000),
    });
  } catch (e) { console.warn('LabLoger 클라우드 백업 실패(이 기기에는 저장됨):', e); }
}

export async function deleteRecordRemote(id) {
  const uidv = await uid();
  if (!uidv) return;
  try {
    const { db, fs, ref } = await collRef(uidv);
    await fs.deleteDoc(ref(id));
    if (teamId()) fs.deleteDoc(fs.doc(db, 'users', uidv, 'labRecords', id)).catch(() => {}); // 예전 개인 백업도 같이 정리
  } catch (e) { console.warn('LabLoger 클라우드 삭제 실패:', e); }
}

export async function pullRecords() {
  const id = await uid();
  if (!id) return [];
  try {
    const { db, fs } = await mods();
    const snaps = [await fs.getDocs(fs.collection(db, 'users', id, 'labRecords'))];
    if (teamId()) snaps.push(await fs.getDocs(fs.collection(db, 'teams', teamId(), 'labRecords')));
    const now = Date.now();
    const byId = new Map();
    const out = [];
    snaps.forEach((snap) => snap.forEach((d) => {
      const v = d.data();
      const expMs = v.expireAt?.toMillis ? v.expireAt.toMillis() : Date.parse(v.expireAt);
      if (Number.isFinite(expMs) && expMs < now) { fs.deleteDoc(d.ref).catch(() => {}); return; }
      const prev = byId.get(d.id);
      if (!prev || (v.updatedAt || '') > (prev.updatedAt || '')) byId.set(d.id, { id: d.id, data: unpackData(v.data), updatedAt: v.updatedAt, owner: v.ownerName || '' });
    }));
    byId.forEach((r) => out.push(r));
    return out;
  } catch (e) { console.warn('LabLoger 클라우드 목록 불러오기 실패:', e); return []; }
}
