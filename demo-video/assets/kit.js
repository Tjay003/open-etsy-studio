// Shared helpers: beat clock, sound-wave levels, app camera, cursor, slabs, typing.
window.LISTED = { x: 388, y: 412 }; // the "Posted on Etsy" box, css px in the capture
window.SHOT_RECT = { x: 274, y: 101, w: 655, h: 491 }; // the main photo slot in the studio capture
window.KIT = (() => {
  const Q = 60 / 112; // one beat, seconds
  const BANDS = 48;
  const raw = Uint8Array.from(atob(window.WAVE_B64), (c) => c.charCodeAt(0));
  const FRAMES = raw.length / BANDS;
  // Level 0-1 of one frequency band at film time t (measured from the music).
  function lvl(t, b) {
    const f = Math.max(0, Math.min(FRAMES - 1.001, t * 30));
    const i = Math.floor(f);
    const k = f - i;
    return Math.pow((raw[i * BANDS + b] * (1 - k) + raw[(i + 1) * BANDS + b] * k) / 255, 0.7);
  }
  // Point an app capture (1440x810 css px) at (cx, cy) with zoom s on the 1920x1080 frame.
  const K = 1920 / 1440;
  function view(cx, cy, s, h = 810) {
    const w = 1920 * s;
    const H = h * K * s;
    return {
      x: Math.min(0, Math.max(1920 - w, 960 - cx * K * s)),
      y: Math.min(0, Math.max(1080 - H, 540 - cy * K * s)),
      scale: s,
    };
  }
  const at = (v, x, y) => ({ x: v.x + x * K * v.scale, y: v.y + y * K * v.scale });
  // Slab caption: wipes in from its left edge, holds dead still, cuts away.
  function slab(tl, sel, from, to) {
    tl.fromTo(sel, { clipPath: "inset(0% 100% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", duration: 0.34, ease: "expo.out" }, from);
    if (to) tl.to(sel, { clipPath: "inset(0% 0% 0% 100%)", duration: 0.2, ease: "power3.in" }, to - 0.2);
  }
  function type(tl, sel, from, dur) {
    const el = document.querySelector(sel);
    const text = el.textContent;
    el.textContent = "";
    const spans = [...text].map((c) => {
      const s = document.createElement("span");
      s.textContent = c;
      s.style.opacity = 0;
      el.appendChild(s);
      return s;
    });
    spans.forEach((s, i) => tl.set(s, { opacity: 1 }, from + (dur * i) / spans.length));
  }
  function click(tl, sel, t) {
    tl.to(sel, { scale: 0.8, duration: 0.07, ease: "power2.in" }, t - 0.07);
    tl.to(sel, { scale: 1, duration: 0.16, ease: "power2.out" }, t);
  }
  // Comb mask: 48 columns open from the middle, loud bands first.
  function comb(p, t, dir) {
    const n = BANDS;
    const w = 1920 / n;
    const top = [];
    const bot = [];
    for (let i = 0; i < n; i++) {
      const b = Math.abs(i - (n - 1) / 2) * 2 | 0;
      const d = (dir > 0 ? i / n : 1 - i / n) * 0.45 + (1 - lvl(t, b)) * 0.3;
      const c = Math.max(0, Math.min(1, (p * 1.75 - d) / 1));
      const h = 541 * c * c * (3 - 2 * c);
      top.push(`${i * w}px ${540 - h}px`, `${(i + 1) * w + 0.5}px ${540 - h}px`);
      bot.unshift(`${i * w}px ${540 + h}px`);
      bot.unshift(`${(i + 1) * w + 0.5}px ${540 + h}px`);
    }
    return `polygon(${top.concat(bot).join(",")})`;
  }
  return { Q, BANDS, lvl, view, at, slab, type, click, comb };
})();
