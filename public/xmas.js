// 🎄 크리스마스 테마 켜기/끄기. 12월엔 자동으로 켜지고(저장된 선택이 있으면 그걸 따름), 메뉴 줄의 🎄 버튼으로 바꿀 수 있어요.
(() => {
  const KEY = 'wwpcr.xmas';
  const get = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const set = (v) => { try { localStorage.setItem(KEY, v); } catch { /* ignore */ } };
  const isDec = () => new Date().getMonth() === 11;
  const on = () => (get() ? get() === 'on' : isDec());
  const snow = document.createElement('div');
  snow.id = 'xmasSnow'; snow.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 28; i++) {
    const f = document.createElement('i');
    f.textContent = i % 5 ? '❄' : '❅';
    f.style.cssText = `left:${(i * 37) % 100}%;font-size:${10 + (i * 7) % 12}px;animation-duration:${9 + (i * 5) % 11}s;animation-delay:-${(i * 3) % 14}s;--dx:${((i * 13) % 80) - 40}px;opacity:${0.5 + (i % 5) / 10}`;
    snow.appendChild(f);
  }
  document.body.appendChild(snow);
  const btn = document.createElement('button');
  btn.id = 'xmasBtn'; btn.type = 'button';
  const apply = () => { document.body.classList.toggle('xmas', on()); btn.title = on() ? '크리스마스 테마 끄기' : '크리스마스 테마 켜기'; btn.setAttribute('aria-pressed', on()); btn.textContent = on() ? '🎄' : '🌲'; };
  btn.addEventListener('click', () => { set(on() ? 'off' : 'on'); apply(); });
  const admin = document.getElementById('adminLink');
  if (admin) admin.insertAdjacentElement('afterend', btn); else document.body.appendChild(btn);
  apply();
})();
