// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// 카메라로 찍은 사진에서 글자를 인식하는 선택 기능. LabLog AI(lablog/)용으로 이미 내려받아 둔
// Tesseract.js 엔진을 /lablog/vendor/tesseract/ 에서 그대로 불러와 쓴다(중복 다운로드 없음).
// 실제로 쓸 때(첫 인식 시도)에만 엔진을 불러온다 — 안 쓰면 이 탭 무게에 영향이 없다.
let workerPromise = null;
const VENDOR = '/lablog/vendor/tesseract/';

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import(`${VENDOR}tesseract.esm.min.js`);
      return Tesseract.createWorker('kor+eng', 1 /* OEM.LSTM_ONLY */, {
        workerPath: `${VENDOR}worker.min.js`, corePath: VENDOR, langPath: `${VENDOR}lang/`, workerBlobURL: false, logger: () => {},
      });
    })();
  }
  return workerPromise;
}

/** 사진(Blob/File)에서 글자를 인식해 전체 텍스트를 돌려준다. */
export async function recognizeText(imageBlob) {
  const worker = await getWorker();
  const { data } = await worker.recognize(imageBlob);
  return (data.text || '').trim();
}
