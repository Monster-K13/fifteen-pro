// game-lesson.js v2 — plays a "mentor script" JSON on a board, move by move. No dependencies.
// New in v2: move grades (excellent, great, good, miss, incorrect, blunder) with board badges,
// a clickable grade timeline, an "engine preferred" hint and a summary. Grades come from the JSON
// (fields "grade" and optional "bestSan", added by grade-lessons.mjs). Without grades it works as before.
//
// Usage:  import { mountLesson } from './game-lesson.js';
//         mountLesson(el, './lessons/x.json', { speak: (t) => mentorSpeak(t), speakGrades: false });
const PIECE_URL = (c, t) => `https://lichess1.org/assets/piece/cburnett/${c}${t}.svg`;
const FILES = "abcdefgh";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

export const GRADES = {
  excellent: { label: "Excellent", sym: "★", color: "#3E8E5E" },
  great:     { label: "Great",     sym: "!",  color: "#4F7FB5" },
  good:      { label: "Good",      sym: "✓", color: "#7FA86B" },
  miss:      { label: "Miss",      sym: "✗", color: "#D9602F" },
  incorrect: { label: "Incorrect", sym: "?",  color: "#C98A1B" },
  blunder:   { label: "Blunder",   sym: "??", color: "#C8433A" },
};
const ORDER = ["excellent", "great", "good", "miss", "incorrect", "blunder"];

const CSS = `
.gl{--g:var(--gold,#D9B45A);--g2:var(--gold-2,#F0D98C);max-width:560px;margin:0 auto;color:#F3EBD8;font-family:inherit}
.gl *{box-sizing:border-box}
.gl [hidden]{display:none!important}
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
.gl-bdg{position:absolute;top:2px;right:2px;z-index:3;width:clamp(20px,40%,30px);aspect-ratio:1;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#fff;font:700 clamp(11px,3.2vw,15px)/1 system-ui,sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.5);border:1.5px solid rgba(255,255,255,.85);pointer-events:none}
.gl-say{min-height:5.2em;margin:14px 0 10px;padding:14px 16px;border-radius:14px;background:rgba(232,220,196,.08);border:1px solid rgba(217,180,90,.24);font-size:1.05rem;line-height:1.5}
.gl-say b{display:block;font-size:.8rem;letter-spacing:.04em;color:var(--g2);margin-bottom:4px}
.gl-chip{display:inline-block;margin-left:8px;padding:2px 9px;border-radius:999px;color:#fff;font-size:.74rem;font-weight:700;letter-spacing:0}
.gl-hint{margin-top:8px;font-size:.92rem;color:#D8CDB3}
.gl-bar{height:6px;border-radius:3px;background:rgba(232,220,196,.18);overflow:hidden;margin:6px 0 10px}
.gl-bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--g),var(--g2))}
.gl-strip{display:flex;flex-wrap:wrap;gap:3px;margin:0 0 12px}
.gl-strip button{width:12px;height:12px;padding:0;border:0;border-radius:3px;background:#4A6656;cursor:pointer}
.gl-strip button.on{outline:2px solid #F3EBD8;outline-offset:1px}
.gl-row{display:flex;gap:8px;flex-wrap:wrap}
.gl-btn{flex:1 1 0;min-width:64px;min-height:48px;padding:0 12px;border-radius:999px;border:1px solid rgba(217,180,90,.4);background:rgba(232,220,196,.08);color:#F3EBD8;font:inherit;font-weight:700;cursor:pointer}
.gl-btn.main{background:linear-gradient(180deg,var(--g2),var(--g));color:#1A1405;border:0}
.gl-btn[aria-pressed="true"]{border-color:var(--g2);background:rgba(217,180,90,.2)}
.gl-btn:disabled{opacity:.4;cursor:default}
.gl-btn:focus-visible,.gl-strip button:focus-visible{outline:3px solid #8B5CF6;outline-offset:2px}
.gl-keys{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.gl-keys .gl-btn{flex:0 0 auto;min-height:44px;font-size:.9rem}
.gl-sum{margin-top:12px;padding:14px 16px;border-radius:14px;background:rgba(232,220,196,.06);border:1px solid rgba(217,180,90,.24);font-size:.95rem;line-height:1.7}
.gl-sum h4{margin:0 0 6px;font-size:1rem}
.gl-sum .gl-chip{margin:0 6px 0 0}
@media (prefers-reduced-motion:reduce){.gl *{transition:none!important}}
`;

export async function mountLesson(root, source, opts = {}) {
  const data = typeof source === "string" ? await (await fetch(source)).json() : source;
  const speak = opts.speak || ((t) => { if (typeof window.mentorSpeak === "function") window.mentorSpeak(t); });
  const speed = opts.wordsPerSecond || 2.6;
  const moves = data.moves;
  const graded = moves.some((m) => m.grade && GRADES[m.grade]);
  let ply = 0, flipped = opts.flipped === true, timer = null, showGrades = opts.showGrades !== false;

  if (!document.getElementById("gl-css")) {
    const st = document.createElement("style"); st.id = "gl-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  root.innerHTML = `<div class="gl">
    <h3 class="gl-title"></h3><div class="gl-meta"></div>
    <div class="gl-board" role="img" aria-label="Chess board"></div>
    <div class="gl-say" aria-live="polite"></div>
    <div class="gl-bar"><i></i></div>
    <div class="gl-strip" role="group" aria-label="Move grades" hidden></div>
    <div class="gl-row">
      <button class="gl-btn" data-a="start" aria-label="Back to start">⏮</button>
      <button class="gl-btn" data-a="prev" aria-label="Previous move">◀ Prev</button>
      <button class="gl-btn main" data-a="play">Play</button>
      <button class="gl-btn" data-a="next" aria-label="Next move">Next ▶</button>
      <button class="gl-btn" data-a="flip" aria-label="Flip board">Flip</button>
    </div>
    <div class="gl-row" style="margin-top:8px" data-grade-row hidden>
      <button class="gl-btn" data-a="grades" aria-pressed="true">Grades: on</button>
      <button class="gl-btn" data-a="summary" aria-pressed="false">Summary</button>
    </div>
    <div class="gl-keys"></div><div class="gl-sum" hidden></div></div>`;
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

  const strip = $(".gl-strip"), dots = [];
  if (graded) {
    $("[data-grade-row]").hidden = false; strip.hidden = false;
    moves.forEach((m, i) => {
      const d = document.createElement("button");
      d.style.background = m.grade && GRADES[m.grade] ? GRADES[m.grade].color : "#4A6656";
      d.setAttribute("aria-label", `${label(i)}${m.grade ? ", " + GRADES[m.grade].label : ""}`);
      d.onclick = () => { stop(); go(i + 1, true); };
      strip.appendChild(d); dots.push(d);
    });
  }

  function parse(fen) {
    const out = []; fen.split("/").forEach((row, ri) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { out.push({ f, r: 7 - ri, ch }); f++; } } });
    return out;
  }
  function draw() {
    const m = ply ? moves[ply - 1] : null;
    const fen = m ? m.fen : START_FEN;
    const pcs = new Map(parse(fen).map((p) => [p.f + "," + p.r, p.ch]));
    const hl = m ? new Set([m.from, m.to]) : new Set();
    const g = m && showGrades && m.grade ? GRADES[m.grade] : null;
    const board = $(".gl-board"); board.innerHTML = "";
    for (let vr = 0; vr < 8; vr++) for (let vf = 0; vf < 8; vf++) {
      const f = flipped ? 7 - vf : vf, r = flipped ? vr : 7 - vr;
      const sq = FILES[f] + (r + 1), light = (f + r) % 2 === 1;
      const d = document.createElement("div");
      d.className = "gl-sq " + (light ? "l" : "d") + (hl.has(sq) ? " hl" : "");
      const ch = pcs.get(f + "," + r);
      if (ch) { const img = document.createElement("img"); const c = ch === ch.toUpperCase() ? "w" : "b"; img.src = PIECE_URL(c, ch.toUpperCase()); img.alt = c + ch.toUpperCase(); img.draggable = false; d.appendChild(img); }
      if (g && m && sq === m.to) { const b = document.createElement("span"); b.className = "gl-bdg"; b.style.background = g.color; b.textContent = g.sym; b.title = g.label; d.appendChild(b); }
      if (vr === 7) { const e = document.createElement("span"); e.className = "gl-co f"; e.textContent = FILES[f]; d.appendChild(e); }
      if (vf === 0) { const e = document.createElement("span"); e.className = "gl-co r"; e.textContent = r + 1; d.appendChild(e); }
      board.appendChild(d);
    }
    const say = $(".gl-say"); say.innerHTML = "";
    const head = document.createElement("b");
    head.textContent = ply === 0 ? "Introduction" : label(ply - 1) + (moves[ply - 1].key ? " ★" : "") + " · " + moves[ply - 1].phase;
    if (g) { const chip = document.createElement("span"); chip.className = "gl-chip"; chip.style.background = g.color; chip.textContent = g.label; head.appendChild(chip); }
    say.appendChild(head);
    const line = ply === 0 ? data.intro : (ply === moves.length ? moves[ply - 1].say + " " + data.outro : moves[ply - 1].say);
    const span = document.createElement("span"); span.textContent = line; say.appendChild(span);
    if (m && showGrades && m.bestSan && ["miss", "incorrect", "blunder"].includes(m.grade)) {
      const h = document.createElement("div"); h.className = "gl-hint"; h.textContent = `The engine preferred ${m.bestSan}.`; say.appendChild(h);
    }
    $(".gl-bar i").style.width = (ply / moves.length * 100) + "%";
    dots.forEach((d, i) => d.classList.toggle("on", i === ply - 1));
    root.querySelector('[data-a="prev"]').disabled = ply === 0;
    root.querySelector('[data-a="start"]').disabled = ply === 0;
    root.querySelector('[data-a="next"]').disabled = ply === moves.length;
    return (opts.speakGrades && g ? g.label + ". " : "") + line;
  }
  function summary() {
    const box = $(".gl-sum"); box.innerHTML = "";
    [["white", data.white, 0], ["black", data.black, 1]].forEach(([, name, start]) => {
      const h = document.createElement("h4"); h.textContent = name; box.appendChild(h);
      const counts = {}; moves.forEach((m, i) => { if (i % 2 === start && m.grade) counts[m.grade] = (counts[m.grade] || 0) + 1; });
      const p = document.createElement("div");
      ORDER.forEach((k) => { if (!counts[k]) return; const c = document.createElement("span"); c.className = "gl-chip"; c.style.background = GRADES[k].color; c.textContent = `${GRADES[k].label} ${counts[k]}`; p.appendChild(c); });
      box.appendChild(p);
    });
    if (data.gradedWith) { const n = document.createElement("div"); n.className = "gl-hint"; n.textContent = `Graded by an engine at depth ${data.gradedWith.depth}. Grades show the engine's view, not the historical value of a move.`; box.appendChild(n); }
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
    else if (act === "grades") { showGrades = !showGrades; a.textContent = "Grades: " + (showGrades ? "on" : "off"); a.setAttribute("aria-pressed", String(showGrades)); draw(); }
    else if (act === "summary") { const box = $(".gl-sum"); const open = box.hidden; if (open) summary(); box.hidden = !open; a.setAttribute("aria-pressed", String(open)); }
    else if (act === "play") { if (timer) { stop(); } else { if (ply >= moves.length) go(0, false); a.textContent = "Pause"; tick(); } }
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { stop(); go(ply + 1, true); }
    if (e.key === "ArrowLeft") { stop(); go(ply - 1, true); }
  });
  go(0, false);
  return { go, stop, get ply() { return ply; } };
}
