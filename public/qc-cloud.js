// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 내부정도관리(시약/인력/장비 × 계획/평가결과) 문서의 저장을 돕는다.
// - 임시저장: 로그인한 사람의 users/{uid}/qcDrafts에 30일간 백업(최선 노력, 실패해도 조용히 무시 — 로컬 저장이 항상 우선).
// - 영구저장: 최상위 qcShared에 저장 — 로그인(승인)한 모두가 읽을 수 있고, 올린 사람 본인만 지울 수 있다. 되돌릴 수 없다.
// - 시약명 자동완성: qcReagentNames에 누적 — 다른 사람이 입력한 시약명도 검색/선택 목록에 같이 나오게 한다.
import { firebaseConfig } from './firebase-config.js';

const TTL_DAYS = 30;

// Firestore는 "배열 안의 배열"(스프레드시트 표 데이터)을 저장하지 못한다 → 문서 내용은 JSON 글자로 저장하고, 읽을 때 되돌린다.
// (예전에 객체로 저장된 문서도 그대로 읽힌다.)
const packData = (data) => JSON.stringify(data ?? {});
const unpackData = (v) => { if (typeof v !== 'string') return v ?? {}; try { return JSON.parse(v); } catch { return {}; } };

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
    }).catch((e) => { modsPromise = null; throw e; });
  }
  return modsPromise;
}

export const available = () => !window.__TAURI__;

async function uid() {
  if (!available()) return null;
  try {
    const { auth } = await mods();
    if (auth.authStateReady) await auth.authStateReady(); // 새로고침 직후 로그인 상태가 복원될 때까지 기다린다(안 기다리면 서버 동기화가 건너뛰어짐)
    return auth.currentUser?.uid ?? null;
  }
  catch (e) { console.warn('내부정도관리 클라우드 연결 실패(오프라인이면 정상):', e); return null; }
}

// ---------- 임시저장(30일): 팀에 소속돼 있으면 팀원 모두 같이 보고 이어 쓰고, 아니면 이 사람만 ----------
const teamId = () => window.__teamId || null;
export async function pushDraft(kind, id, data) {
  const u = await uid(); if (!u) return;
  try {
    const { db, fs } = await mods();
    const updatedAt = new Date().toISOString();
    const { auth } = await mods();
    const ref = teamId() ? fs.doc(db, 'teams', teamId(), 'qcDrafts', id) : fs.doc(db, 'users', u, 'qcDrafts', id);
    await fs.setDoc(ref, { kind, data: packData(data), updatedAt, expireAt: new Date(Date.now() + TTL_DAYS * 86400000), ...(teamId() ? { ownerUid: u, ownerName: auth.currentUser?.displayName || auth.currentUser?.email || '' } : {}) });
  } catch (e) { console.warn('내부정도관리 임시저장 백업 실패(이 기기에는 저장됨):', e); }
}
export async function deleteDraftRemote(id) {
  const u = await uid(); if (!u) return;
  try {
    const { db, fs } = await mods();
    await fs.deleteDoc(teamId() ? fs.doc(db, 'teams', teamId(), 'qcDrafts', id) : fs.doc(db, 'users', u, 'qcDrafts', id));
    if (teamId()) fs.deleteDoc(fs.doc(db, 'users', u, 'qcDrafts', id)).catch(() => {});
  }
  catch (e) { console.warn('내부정도관리 임시저장 삭제 실패:', e); }
}
export async function pullDrafts(kind) {
  const u = await uid(); if (!u) return [];
  try {
    const { db, fs } = await mods();
    const snaps = [await fs.getDocs(fs.collection(db, 'users', u, 'qcDrafts'))];
    if (teamId()) snaps.push(await fs.getDocs(fs.collection(db, 'teams', teamId(), 'qcDrafts')));
    const now = Date.now(), byId = new Map(), out = [];
    snaps.forEach((snap) => snap.forEach((d) => {
      const v = d.data(); if (v.kind !== kind) return;
      const expMs = v.expireAt?.toMillis ? v.expireAt.toMillis() : Date.parse(v.expireAt);
      if (Number.isFinite(expMs) && expMs < now) { fs.deleteDoc(d.ref).catch(() => {}); return; }
      const prev = byId.get(d.id);
      if (!prev || (v.updatedAt || '') > (prev.updatedAt || '')) byId.set(d.id, { id: d.id, data: unpackData(v.data), updatedAt: v.updatedAt, owner: v.ownerName || '' });
    }));
    byId.forEach((r) => out.push(r));
    return out;
  } catch (e) { console.warn('내부정도관리 임시저장 목록 불러오기 실패:', e); return []; }
}

// ---------- 영구저장(승인된 모두가 읽음, 올린 사람만 지울 수 있음, 고칠 수 없음) ----------
export async function pushShared(kind, data) {
  const u = await uid(); if (!u) throw new Error('로그인한 상태에서만 올릴 수 있어요');
  const { db, fs, auth } = await mods();
  const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await fs.setDoc(fs.doc(db, 'qcShared', id), { kind, data: packData(data), ownerUid: u, ownerName: auth.currentUser?.displayName || auth.currentUser?.email || '', createdAt: new Date().toISOString() });
  return id;
}
export async function pullShared(kind) {
  if (!available()) return [];
  try {
    const { db, fs } = await mods();
    const snap = await fs.getDocs(fs.query(fs.collection(db, 'qcShared'), fs.where('kind', '==', kind)));
    const out = []; snap.forEach((d) => { const v = d.data(); out.push({ ...v, data: unpackData(v.data), id: d.id }); }); return out;
  } catch (e) { console.warn('내부정도관리 공유 문서함 불러오기 실패:', e); return []; }
}
export async function deleteShared(id) {
  const { db, fs } = await mods();
  await fs.deleteDoc(fs.doc(db, 'qcShared', id));
}

// ---------- 시약명 자동완성(누적, 승인된 모두가 같이 씀) ----------
// 추출시약·증폭시약은 kind('ext'/'amp')로 나눠서 저장·조회한다 — 자동완성 목록이 섞이지 않게.
export async function noteReagentName(name, kind) {
  const n = String(name ?? '').trim(); if (!n || !available()) return;
  const k = kind === 'amp' ? 'amp' : 'ext';
  const u = await uid(); if (!u) return;
  try {
    const { db, fs } = await mods();
    const id = `${k}_${n.replace(/[/\s]+/g, '_').slice(0, 120)}`;
    await fs.setDoc(fs.doc(db, 'qcReagentNames', id), { name: n, kind: k, lastUsedAt: new Date().toISOString() }, { merge: true });
  } catch (e) { console.warn('시약명 저장 실패(자동완성에만 영향):', e); }
}
export async function listReagentNames(kind) {
  if (!available()) return [];
  const k = kind === 'amp' ? 'amp' : 'ext';
  try {
    const { db, fs } = await mods();
    const snap = await fs.getDocs(fs.query(fs.collection(db, 'qcReagentNames'), fs.where('kind', '==', k)));
    const out = []; snap.forEach((d) => out.push(d.data().name)); return out;
  } catch (e) { console.warn('시약명 목록 불러오기 실패:', e); return []; }
}
