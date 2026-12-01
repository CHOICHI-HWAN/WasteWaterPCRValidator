// 손으로 타이핑하기 어려운 환경을 위한 카메라+OCR 입력 보조.
// 오프라인(기기 전용 모드)에서도 동작해야 하므로 Tesseract.js를 CDN 없이
// vendor/tesseract/ 에 전체(엔진+한국어/영어 학습데이터)를 내려받아 셀프호스팅한다.
import Tesseract from './vendor/tesseract/tesseract.esm.min.js';

const VENDOR = 'vendor/tesseract/';
let workerPromise = null;

function getWorker() {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker('kor+eng', 1 /* OEM.LSTM_ONLY */, {
      workerPath: `${VENDOR}worker.min.js`,
      corePath: VENDOR,
      langPath: `${VENDOR}lang/`,
      workerBlobURL: false, // CSP worker-src 'self'만 허용 — blob: worker 생성 방식을 쓰지 않음
      logger: () => {},
    });
  }
  return workerPromise;
}

/** 사진(Blob/File)에서 글자를 인식해 전체 텍스트를 돌려준다. */
export async function recognizeText(imageBlob) {
  const worker = await getWorker();
  const { data } = await worker.recognize(imageBlob);
  return (data.text || '').trim();
}

/** 숫자 입력란용: 인식된 텍스트에서 첫 번째 숫자(소수점 포함)만 뽑아낸다. */
export function firstNumber(text) {
  const m = text.match(/-?\d+(?:[.,]\d+)?/);
  return m ? m[0].replace(',', '.') : '';
}
