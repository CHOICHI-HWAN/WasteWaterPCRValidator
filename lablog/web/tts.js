// 음성 안내(TTS) 보조 — 브라우저 내장 SpeechSynthesis만 쓴다 (추가 다운로드 없음, 오프라인 동작).
let koVoice;
function pickVoice() {
  if (typeof speechSynthesis === 'undefined') return null;
  if (koVoice === undefined) {
    const voices = speechSynthesis.getVoices();
    koVoice = voices.find((v) => v.lang === 'ko-KR') || voices.find((v) => v.lang?.startsWith('ko')) || null;
  }
  return koVoice;
}
if (typeof speechSynthesis !== 'undefined') {
  speechSynthesis.onvoiceschanged = () => { koVoice = undefined; };
}

/** 문장을 한국어 음성으로 읽어 주고, 다 읽으면 끝나는 Promise. */
export function speak(text) {
  return new Promise((resolve) => {
    if (typeof speechSynthesis === 'undefined') { resolve(); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR';
    const voice = pickVoice();
    if (voice) u.voice = voice;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking() {
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}

export const ttsSupported = typeof speechSynthesis !== 'undefined';
