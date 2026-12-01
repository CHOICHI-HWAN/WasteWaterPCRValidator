// 앱 화면(셸)과 원본 파일을 캐시해 오프라인에서도 열리도록 한다.
// API 데이터는 IndexedDB(localdb.js)가 담당한다.
const SHELL = 'lablog-shell-v4';
const FILES = 'lablog-files-v1';
// OCR 엔진(vendor/tesseract/*)은 용량이 커서(수 MB) 설치 시 미리 받지 않고, 실제로 카메라 인식 버튼을
// 처음 쓸 때 일반 네트워크 요청으로 받아와 아래 fetch 핸들러가 자동으로 캐시한다.
const ASSETS = ['./', 'index.html', 'styles.css', 'app.js', 'localdb.js', 'localapi.js', 'draft.js', 'masterdata.js', 'ocr.js', 'tts.js', 'icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![SHELL, FILES].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // 원본 파일은 해시 주소라 내용이 바뀌지 않음 → 캐시 우선
  if (/^\/api\/files\/[0-9a-f]{64}$/.test(url.pathname)) {
    e.respondWith(caches.open(FILES).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  if (url.pathname.startsWith('/api/')) return; // API는 항상 네트워크

  // 앱 셸: 네트워크 우선, 실패 시 캐시
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('index.html'))),
  );
});
