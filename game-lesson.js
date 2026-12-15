// game-lesson.js — plays a "mentor script" JSON on a board, move by move. No dependencies.
// Usage:  import { mountLesson } from './game-lesson.js';
//         mountLesson(document.getElementById('lesson'), './karpov-kasparov-1985-g16.json', { speak: (t) => mentorSpeak(t) });
const PIECE_URL = (c, t) => `https://lichess1.org/assets/piece/cburnett/${c}${t}.svg`;
const FILES = "abcdefgh";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

const CSS = `
.gl{--g:var(--gold,#D9B45A);--g2:var(--gold-2,#F0D98C);max-width:560px;margin:0 auto;color:#F3EBD8;font-family:inherit}
.gl *{box-sizing:border-box}
.gl-title{font-family:var(--royal-serif,Georgia,serif);font-size:1.35rem;font-weight:700;margin:0 0 4px}
.gl-meta{font-size:.9rem;color:#A8B2A3;margin-bottom:12px}
.gl-board{position:relative;display:grid;grid-template-columns:repeat(8,1fr);aspect-ratio:1;width:100%;border-radius:12px;overflow:hidden;box-shadow:0 0 0 2px rgba(217,180,90,.35),0 24px 50px -24px rgba(4,12,8,.9);touch-action:manipulation}
.gl-sq{position:relative;display:flex;align-items:center;justify-content:center}
.gl-sq.l{background:#E8DCC4}.gl-sq.d{background:#4E7A5C}
.gl-sq.hl::before{content:"";position:absolute;inset:0;background:rgba(139,92,246,.55)}
.gl-sq img{position:relative;width:100%;height:100%;display:block;font-size:12px;color:#000}
.gl-co{position:absolute;font-size:10px;font-weight:700;opacity:.75;pointer-events:none}
.gl-co.f{right:3px;bottom:1px}.gl-co.r{left:3px;top:1px}
.gl-sq.l .gl-co{color:#4E7A5C}.gl-sq.d .gl-co{color:#E8DCC4}
.gl-say{min-height:5.2em;margin:14px 0 10px;padding:14px 16px;border-radius:14px;background:rgba(232,220,196,.08);border:1px solid rgba(217,180,90,.24);font-size:1.05rem;line-height:1.5}
.gl-say b{display:block;font-size:.78rem;letter-spacing:.04em;color:var(--g2);margin-bottom:4px}
.gl-bar{height:6px;border-radius:3px;background:rgba(232,220,196,.18);overflow:hidden;margin:6px 0 12px}
.gl-bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--g),var(--g2))}
.gl-row{display:flex;gap:8px;flex-wrap:wrap}
.gl-btn{flex:1 1 0;min-width:64px;min-height:48px;padding:0 12px;border-radius:999px;border:1px solid rgba(217,180,90,.4);background:rgba(232,220,196,.08);color:#F3EBD8;font:inherit;font-weight:700;cursor:pointer}
.gl-btn.main{background:linear-gradient(180deg,var(--g2),var(--g));color:#1A1405;border:0}
.gl-btn:disabled{opacity:.4;cursor:default}
.gl-btn:focus-visible{outline:3px solid #8B5CF6;outline-offset:2px}
.gl-keys{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.gl-keys .gl-btn{flex:0 0 auto;min-height:44px;font-size:.9rem}
@media (prefers-reduced-motion:reduce){.gl *{transition:none!important}}
`;

export async function mountLesson(root, source, opts = {}) {
  const data = typeof source === "string" ? await (await fetch(source)).json() : source;
  const speak = opts.speak || ((t) => { if (typeof window.mentorSpeak === "function") window.mentorSpeak(t); });
  const speed = opts.wordsPerSecond || 2.6;       // auto-play reading speed
  const moves = data.moves;
  let ply = 0, flipped = opts.flipped === true, timer = null;

  if (!document.getElementById("gl-css")) {
    const st = document.createElement("style"); st.id = "gl-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  root.innerHTML = `<div class="gl">
    <h3 class="gl-title"></h3><div class="gl-meta"></div>
    <div class="gl-board" role="img" aria-label="Chess board"></div>
    <div class="gl-say" aria-live="polite"></div>
    <div class="gl-bar"><i></i></div>
    <div class="gl-row">
      <button class="gl-btn" data-a="start" aria-label="Back to start">⏮</button>
      <button class="gl-btn" data-a="prev" aria-label="Previous move">◀ Prev</button>
      <button class="gl-btn main" data-a="play">Play</button>
      <button class="gl-btn" data-a="next" aria-label="Next move">Next ▶</button>
      <button class="gl-btn" data-a="flip" aria-label="Flip board">Flip</button>
    </div>
    <div class="gl-keys"></div></div>`;
  const $ = (s) => root.querySelector(s);
  $(".gl-title").textContent = data.title;
  $(".gl-meta").textContent = `${data.event} · ${data.white} vs ${data.black} · ${data.result}`;

  const label = (i) => { const n = Math.floor(i / 2) + 1; return i % 2 === 0 ? `${n}. ${moves[i].san}` : `${n}… ${moves[i].san}`; };
  const keys = $(".gl-keys");
  moves.forEach((m, i) => {
    if (!m.key) return;
    const b = document.createElement("button");
    b.className = "gl-btn"; b.textContent = "★ " + label(i);
    b.onclick = () => { stop(); go(i + 1, true); };
    keys.appendChild(b);
  });

  function parse(fen) {
    const out = []; fen.split("/").forEach((row, ri) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { out.push({ f, r: 7 - ri, ch }); f++; } } });
    return out;
  }
  function draw() {
    const m = ply ? moves[ply - 1] : null;
    const fen = m ? m.fen : START_FEN;
    const pcs = new Map(parse(fen).map((p) => [p.f + "," + p.r, p.ch]));
    const hl = m ? new Set([m.from, m.to]) : new Set();
    const board = $(".gl-board"); board.innerHTML = "";
    for (let vr = 0; vr < 8; vr++) for (let vf = 0; vf < 8; vf++) {
      const f = flipped ? 7 - vf : vf, r = flipped ? vr : 7 - vr;
      const sq = FILES[f] + (r + 1), light = (f + r) % 2 === 1;
      const d = document.createElement("div");
      d.className = "gl-sq " + (light ? "l" : "d") + (hl.has(sq) ? " hl" : "");
      const ch = pcs.get(f + "," + r);
      if (ch) { const img = document.createElement("img"); const c = ch === ch.toUpperCase() ? "w" : "b"; img.src = PIECE_URL(c, ch.toUpperCase()); img.alt = c + ch.toUpperCase(); img.draggable = false; d.appendChild(img); }
      if (vr === 7) { const e = document.createElement("span"); e.className = "gl-co f"; e.textContent = FILES[f]; d.appendChild(e); }
      if (vf === 0) { const e = document.createElement("span"); e.className = "gl-co r"; e.textContent = r + 1; d.appendChild(e); }
      board.appendChild(d);
    }
    const line = ply === 0 ? data.intro : (ply === moves.length ? moves[ply - 1].say + " " + data.outro : moves[ply - 1].say);
    $(".gl-say").innerHTML = `<b>${ply === 0 ? "Introduction" : label(ply - 1) + (moves[ply - 1].key ? " ★" : "") + " · " + moves[ply - 1].phase}</b>`;
    const span = document.createElement("span"); span.textContent = line; $(".gl-say").appendChild(span);
    $(".gl-bar i").style.width = (ply / moves.length * 100) + "%";
    root.querySelector('[data-a="prev"]').disabled = ply === 0;
    root.querySelector('[data-a="start"]').disabled = ply === 0;
    root.querySelector('[data-a="next"]').disabled = ply === moves.length;
    return line;
  }
  function go(n, say) { ply = Math.max(0, Math.min(moves.length, n)); const line = draw(); if (say) speak(line); }
  function stop() { clearTimeout(timer); timer = null; const b = root.querySelector('[data-a="play"]'); b.textContent = ply === moves.length ? "Replay" : "Play"; }
  function tick() {
    if (ply >= moves.length) { stop(); return; }
    go(ply + 1, true);
    const words = (moves[ply - 1].say || "").split(/\s+/).length;
    timer = setTimeout(tick, Math.max(2400, (words / speed) * 1000 + 900));
  }
  root.addEventListener("click", (e) => {
    const a = e.target.closest("[data-a]"); if (!a) return;
    const act = a.dataset.a;
    if (act === "next") { stop(); go(ply + 1, true); }
    else if (act === "prev") { stop(); go(ply - 1, true); }
    else if (act === "start") { stop(); go(0, true); }
    else if (act === "flip") { flipped = !flipped; draw(); }
    else if (act === "play") {
      if (timer) { stop(); } else { if (ply >= moves.length) go(0, false); a.textContent = "Pause"; tick(); }
    }
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { stop(); go(ply + 1, true); }
    if (e.key === "ArrowLeft") { stop(); go(ply - 1, true); }
  });
  go(0, false);
  return { go, stop, get ply() { return ply; } };
}
