// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 사용자가 눈으로 보정한 PRNT 플라크 위치를, 나중에 모델을 더 학습시킬 수 있도록 영구 보관한다.
// 개인정보는 넣지 않는다 — 사진(플레이트) + 보정된 점 좌표 + 플레이트 규격뿐, 검체명·작성자·파일명은 빼고 보낸다.
// 로그인한 사람만 "올리기(create)"만 할 수 있고, 본인을 포함해 아무도 다시 읽거나 고치거나 지울 수 없다(관리자 전용, firestore.rules/storage.rules).
import { firebaseConfig } from './firebase-config.js';

let modsPromise = null;
function mods() {
  if (!modsPromise) {
    modsPromise = Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js'),
    ]).then(([appMod, authMod, fsMod, stMod]) => {
      const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(firebaseConfig);
      return { auth: authMod.getAuth(app), db: fsMod.getFirestore(app), fs: fsMod, storage: stMod.getStorage(app), st: stMod };
    }).catch((e) => { modsPromise = null; throw e; });
  }
  return modsPromise;
}

export const available = () => !window.__TAURI__;

// data: { wellType, pxPerMm, wells: [{row,col,r}], blobsByWell: [{row,col,points:[{cx,cy,area}...]}] }, imageBlob: Blob(JPEG)
export async function submitTrainingSample(data, imageBlob) {
  if (!available()) throw new Error('데스크톱 앱에서는 쓸 수 없어요');
  const { auth, db, fs, storage, st } = await mods();
  if (!auth.currentUser) throw new Error('로그인한 상태에서만 올릴 수 있어요');
  const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const path = `prntTraining/${id}.jpg`;
  const imgRef = st.ref(storage, path);
  await st.uploadBytes(imgRef, imageBlob, { contentType: 'image/jpeg' });
  await fs.setDoc(fs.doc(db, 'prntTraining', id), {
    wellType: data.wellType,
    pxPerMm: data.pxPerMm ?? null,
    wells: data.wells,
    blobsByWell: data.blobsByWell,
    imagePath: path,
    createdAt: new Date().toISOString(),
  });
  return id;
}
