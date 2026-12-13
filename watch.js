(() => {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const views = { dash: $("#v-dash"), analyze: $("#v-analyze"), story: $("#v-story") };
  const show = (name) => {
    for (const k in views) views[k].hidden = k !== name;
    $("#tab-dash").classList.toggle("on", name === "dash");
    $("#tab-analyze").classList.toggle("on", name !== "dash");
    document.body.style.overflow = name === "story" ? "hidden" : "";
    window.scrollTo(0, 0);
  };
  document.querySelectorAll(".tab[data-view]").forEach((t) => t.addEventListener("click", () => show(t.dataset.view)));

  const CFG = { quick: { depth: 8, ms: 150 }, standard: { depth: 10, ms: 300 }, thorough: { depth: 12, ms: 700 } };
  const GAME_LIMIT = 15;
  const DRAWS = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const nextFrame = (fn) => (window.requestAnimationFrame ? window.requestAnimationFrame(fn) : setTimeout(fn, 16));

  let run = 0, pool = [], state = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  let audioCtx = null;
  // One mute choice, kept on the device. It also silences the intro sound.
  let muted = false;
  try { muted = localStorage.getItem("kw-watch-muted") === "true"; } catch (_) { }
  function paintMute() {
    const b = $("#mute-btn");
    if (b) {
      b.textContent = muted ? "🔇" : "🔊";
      b.setAttribute("aria-pressed", String(muted));
      b.setAttribute("aria-label", muted ? "Sound is off. Turn sound on" : "Mute all sound");
      b.title = muted ? "Sound is off" : "Mute all sound";
    }
    const v = $("#short-video");
    if (v) v.muted = muted;
  }
  function toggleMute() {
    muted = !muted;
    try { localStorage.setItem("kw-watch-muted", String(muted)); } catch (_) { }
    paintMute();
  }
  paintMute();
  $("#mute-btn").addEventListener("click", toggleMute);

  function playSound(kind) {
    if (muted) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const t = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain); gain.connect(audioCtx.destination);
      if (kind === "swipe") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(440, t);
        osc.frequency.exponentialRampToValueAtTime(660, t + 0.09);
        gain.gain.setValueAtTime(0.045, t);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.12);
        osc.start(t); osc.stop(t + 0.13);
      } else if (kind === "success") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(523.25, t);
        osc.frequency.setValueAtTime(783.99, t + 0.11);
        gain.gain.setValueAtTime(0.07, t);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.32);
        osc.start(t); osc.stop(t + 0.33);
      } else {
        osc.type = "square";
        osc.frequency.setValueAtTime(300, t);
        gain.gain.setValueAtTime(0.03, t);
        gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.08);
        osc.start(t); osc.stop(t + 0.09);
      }
    } catch (_) { }
  }

  async function fetchGames(user, type, limit) {
    const res = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(user)}/games/archives`);
    if (res.status === 404) throw new Error("not-found");
    if (!res.ok) throw new Error("network");
    const { archives } = await res.json();
    const out = [];
    for (let i = archives.length - 1; i >= 0 && out.length < limit; i--) {
      const r = await fetch(archives[i]);
      if (!r.ok) continue;
      const { games } = await r.json();
      for (let k = games.length - 1; k >= 0 && out.length < limit; k--) {
        const g = games[k];
        if (g.rules !== "chess" || !g.pgn) continue;
        if (type !== "all" && g.time_class !== type) continue;
        out.push(g);
      }
    }
    return out;
  }

  async function fetchStats(user) {
    const res = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(user)}/stats`);
    if (!res.ok) return null;
    const j = await res.json();
    const modes = ["chess_rapid", "chess_blitz", "chess_bullet", "chess_daily"];
    let win = 0, loss = 0, draw = 0, best = null;
    for (const m of modes) {
      const r = j && j[m] && j[m].record;
      if (!r) continue;
      win += r.win || 0; loss += r.loss || 0; draw += r.draw || 0;
    }
    for (const m of modes) {
      const rating = j && j[m] && j[m].best && j[m].best.rating;
      if (rating && (!best || rating > best.rating)) best = { rating, mode: m.replace("chess_", "") };
    }
    const total = win + loss + draw;
    return total ? { win, loss, draw, total, best } : null;
  }

  function terminationOf(pgn) {
    const m = String(pgn).match(/\[Termination\s+"([^"]+)"\]/i);
    const t = (m ? m[1] : "").toLowerCase();
    if (/time forfeit|timeout|time out|abandon/.test(t)) return "time";
    if (/checkmate/.test(t)) return "checkmate";
    if (/resign/.test(t)) return "resign";
    if (/stalemate|repetition|agreement|insufficient|50 move|fifty/.test(t)) return "draw";
    return "other";
  }

  function parseGame(g, user) {
    try {
      const me = g.white.username.toLowerCase() === user ? "white" : "black";
      const opp = me === "white" ? "black" : "white";
      const chess = new Chess();
      if (!chess.load_pgn(g.pgn)) return null;
      const moves = chess.history({ verbose: true });
      if (!moves.length) return null;
      const replay = new Chess();
      const fens = [replay.fen()];
      for (const m of moves) {
        replay.move({ from: m.from, to: m.to, promotion: m.promotion });
        fens.push(replay.fen());
      }
      return {
        url: g.url, me, moves, fens, finalFen: fens[fens.length - 1],
        oppName: g[opp].username, oppRating: g[opp].rating, myRating: g[me].rating,
        result: g[me].result, mate: g[opp].result === "checkmated" && replay.in_checkmate(),
        myMoves: Math.ceil(moves.length / 2), timeClass: g.time_class, ended: g.end_time,
        termination: terminationOf(g.pgn),
      };
    } catch (_) { return null; }
  }
  const outcome = (g) => (g.result === "win" ? "win" : DRAWS.has(g.result) ? "draw" : "loss");

  const gameCacheKey = (g) => `chessrecap:v3:${state.user}:${state.cfg.depth}:${g.url}`;
  const loadGameCache = (g) => { try { return JSON.parse(localStorage.getItem(gameCacheKey(g))); } catch (_) { return null; } };
  const saveGameCache = (g, r) => { try { localStorage.setItem(gameCacheKey(g), JSON.stringify(r)); } catch (_) {} };

  const SUMMARY_TTL = 12 * 60 * 60 * 1000;
  const summaryKey = (user, type, depth) => `chessrecap:v4:summary:${user}:${type}:${depth}`;
  function loadSummary(user, type, depth) {
    try {
      const raw = JSON.parse(localStorage.getItem(summaryKey(user, type, depth)));
      if (!raw || !raw.ts || Date.now() - raw.ts > SUMMARY_TTL || !Array.isArray(raw.games) || !raw.games.length) return null;
      return raw;
    } catch (_) { return null; }
  }
  function saveSummary() {
    if (!state || state.engineFailed || !state.games.length) return;
    try {
      localStorage.setItem(summaryKey(state.user, state.typeKey, state.depthKey), JSON.stringify({
        ts: Date.now(), games: state.games, results: state.results, stats: state.stats,
        realPuzzle: state.realPuzzle || null,
      }));
    } catch (_) {}
  }

  const ROAD_TEXT = { wait: "Waiting", prog: "In progress", done: "Completed", na: "Unavailable" };
  function setRoad(k, st) {
    const li = document.querySelector(`#road li[data-k="${k}"]`);
    li.className = st === "na" ? "wait" : st;
    li.querySelector("small").textContent = ROAD_TEXT[st];
  }
  function setStatus(text, kind) {
    const el = $("#status");
    el.textContent = text || "";
    el.className = "status" + (kind ? " " + kind : "");
  }
  function landingError(text) {
    const el = $("#err");
    el.textContent = text || ""; el.hidden = !text;
    if (text) show("dash");
  }

  $("#form").addEventListener("submit", (e) => { e.preventDefault(); start($("#user").value.trim().toLowerCase()); });

  async function start(user) {
    if (!user) return;
    if (typeof Chess === "undefined") { landingError("chess.js failed to load (a blocker or network issue). Reload the page and try again."); return; }
    const myRun = ++run;
    pool.forEach((e) => e.terminate()); pool = [];
    try { history.replaceState(null, "", "?user=" + encodeURIComponent(user)); } catch (_) {}
    const typeKey = $("#type").value, depthKey = $("#depth").value;
    state = {
      user, games: [], results: {}, done: 0, total: 0, engineFailed: false, running: false,
      stats: null, realPuzzle: null, cfg: CFG[depthKey], typeKey, depthKey,
    };
    landingError("");
    ["rating", "accuracy", "brilliant", "mate"].forEach((k) => setRoad(k, "wait"));
    $("#banner").hidden = true;
    $("#progress").hidden = false; $("#progress").removeAttribute("value");
    setStatus("Checking for a saved recap…");
    show("analyze");
    loadPuzzle(0);

    const cached = loadSummary(user, typeKey, depthKey);
    if (cached) {
      state.games = cached.games;
      state.results = cached.results || {};
      state.stats = cached.stats || null;
      state.total = state.games.length;
      state.done = state.total;
      $("#progress").hidden = true;
      setRoad("rating", "done"); setRoad("mate", "done");
      if (cached.engineFailed) {
        setRoad("accuracy", "na"); setRoad("brilliant", "na");
        setStatus("Loaded your saved recap. Engine data was unavailable when it was saved.", "bad");
      } else {
        setRoad("accuracy", "done"); setRoad("brilliant", "done");
        setStatus("Loaded your saved recap — no re-analysis needed.", "ok");
      }
      const d = derive();
      $("#badge").textContent = `⚡ @${user}: ${d.wins.length} wins, ${state.games.length} games`;
      if (cached.realPuzzle) setRealPuzzle(cached.realPuzzle);
      $("#banner").hidden = false;
      openRecapIfHere();
      return;
    }

    setStatus(`Fetching your last ${GAME_LIMIT} games from chess.com…`);
    let raw, stats = null;
    try {
      [raw, stats] = await Promise.all([
        fetchGames(user, typeKey, GAME_LIMIT),
        fetchStats(user).catch(() => null),
      ]);
    } catch (err) {
      landingError(err.message === "not-found" ? `There is no chess.com player called "${user}".` : "Couldn't reach chess.com. Check your connection and try again.");
      return;
    }
    if (myRun !== run) return;

    state.stats = stats;
    state.games = raw.map((g) => parseGame(g, user)).filter(Boolean);
    if (!state.games.length) { landingError("No finished standard games found for that player and filter."); return; }
    state.total = state.games.length;
    for (const g of state.games) {
      const c = loadGameCache(g);
      if (c) { state.results[g.url] = c; state.done++; }
    }
    const d = derive();
    $("#badge").textContent = `⚡ @${user}: ${d.wins.length} wins, ${state.games.length} games`;
    setRoad("rating", "done"); setRoad("mate", "done");
    setRoad("accuracy", "prog"); setRoad("brilliant", "prog");
    state.running = true;
    update();
    await analyzeAll(myRun);
    if (myRun !== run) return;
    state.running = false;
    await finish();
  }

  async function finish() {
    $("#progress").hidden = true;
    if (state.engineFailed) {
      setRoad("accuracy", "na"); setRoad("brilliant", "na");
      setStatus("The chess engine couldn't load, so accuracy and brilliant moves are unavailable. A partial recap is ready.", "bad");
    } else {
      setRoad("accuracy", "done"); setRoad("brilliant", "done");
      setStatus("✓ Analysis complete", "ok");
    }
    if (!state.engineFailed) {
      setStatus("Picking a puzzle from one of your games…");
      await prepareRealPuzzle();
      setStatus("✓ Analysis complete", "ok");
    }
    saveSummary();
    $("#banner").hidden = false;
    openRecapIfHere();
  }

  // Open the recap as soon as the analysis is done, unless the user has
  // already switched to another tab while it was running.
  function openRecapIfHere() {
    if (views.analyze.hidden || views.story.hidden === false) return;
    buildStory();
  }

  function update() {
    if (!state.running) return;
    $("#progress").max = state.total; $("#progress").value = state.done;
    if (!state.engineFailed) setStatus(`Analysing games: ${state.done} of ${state.total} done.`);
  }

  async function analyzeAll(myRun) {
    const pending = state.games.filter((g) => !state.results[g.url]);
    if (!pending.length) return;
    setStatus("Starting the chess engine…");
    let first;
    try { first = await createEngine(); } catch (_) { state.engineFailed = true; return; }
    if (myRun !== run) { first.engine.terminate(); return; }
    pool = [first.engine];
    setStatus(`Engine ready (${first.mode === "local" ? "hosted with the site" : "from CDN"}).`);

    let idx = 0;
    const work = async (engine) => {
      while (myRun === run) {
        const g = pending[idx++];
        if (!g) break;
        try {
          const res = await analyzeGame(engine, g, state.cfg, () => myRun === run);
          if (myRun !== run) return;
          state.results[g.url] = res; saveGameCache(g, res);
        } catch (_) {
          if (myRun !== run) return;
          state.results[g.url] = { failed: true, brilliants: [], blunders: [], accuracy: null };
        }
        state.done++; update();
      }
    };
    const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    const helpers = [];
    for (let i = 1; i < Math.min(size, pending.length); i++) {
      helpers.push(createEngine({ src: first.src, mode: first.mode }).then(async (r) => {
        if (myRun !== run) { r.engine.terminate(); return; }
        pool.push(r.engine); await work(r.engine);
      }).catch(() => {}));
    }
    await Promise.all([work(first.engine), ...helpers]);
  }

  function findBlunder() {
    let best = null;
    for (const g of state.games) {
      const r = state.results[g.url];
      if (!r || r.failed) continue;
      for (const b of r.blunders || []) {
        if (!g.moves[b.ply + 1]) continue;
        if (!best || b.drop > best.b.drop) best = { g, b };
      }
    }
    return best;
  }

  async function prepareRealPuzzle() {
    const found = findBlunder();
    if (!found) { state.realPuzzle = null; return; }
    const { g, b } = found;
    let uci = null;
    try {
      if (pool[0] && typeof pool[0].bestMove === "function") {
        uci = await pool[0].bestMove(b.fenAfter, state.cfg.depth, state.cfg.ms);
      }
    } catch (_) { uci = null; }
    if (!uci) {
      const reply = g.moves[b.ply + 1];
      if (reply) uci = reply.from + reply.to + (reply.promotion || "");
    }
    if (!uci) { state.realPuzzle = null; return; }
    const probe = new Chess(b.fenAfter);
    const mv = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (!mv) { state.realPuzzle = null; return; }
    state.realPuzzle = {
      name: "Punish your blunder",
      tag: "From your games",
      goal: `In one of your games you played ${b.san} here. Find the move that punishes it.`,
      fen: b.fenAfter,
      line: [uci],
      done: `${mv.san} is the move that punishes it. ${b.san} cost you roughly ${b.drop}% of your winning chances.`,
      local: true,
    };
    setRealPuzzle(state.realPuzzle);
  }

  const PUZZLES = [
    { name: "Back-rank mate", tag: "Mate in 1", goal: "Deliver checkmate in one move.", fen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
      line: ["d1d8"], anyMate: true, done: "Rd8#. Black's own pawns trap the king on the back rank." },
    { name: "Knight fork", tag: "Win the queen", goal: "Win the black queen.", fen: "4k3/1q6/8/8/4N3/8/8/4K3 w - - 0 1",
      line: ["e4d6"], done: "Nd6+ forks the king and the queen. The queen falls next." },
    { name: "Smothered mate", tag: "Mate in 2", goal: "Force checkmate in 2 moves.", fen: "r5rk/6pp/7N/8/8/1Q6/6PP/6K1 w - - 0 1",
      line: ["b3g8", "a8g8", "h6f7"], anyMate: true, done: "Qxg8+! Rxg8 Nf7#. The rook on g8 blocks the king's only escape square." },
    { name: "Saavedra study", tag: "Study: win", goal: "Win the endgame without falling for a stalemate trap.", fen: "8/8/1KP5/3r4/8/8/8/k7 w - - 0 1",
      line: ["c6c7", "d5d6", "b6b5", "d6d5", "b5b4", "d5d4", "b4b3", "d4d3", "b3c2", "d3d4", "c7c8r"],
      done: "c8=R! Promoting to a queen allows Rc4+ and stalemate. The rook threatens Ra8#." },
    { name: "Reti study", tag: "Study: draw", goal: "Draw a seemingly lost pawn race.", fen: "7K/8/k1P5/7p/8/8/8/8 w - - 0 1",
      line: ["h8g7", "h5h4", "g7f6", "a6b6", "f6e5", "b6c6", "e5f4"],
      done: "The white king chases the h-pawn and supports its own c-pawn at once. Draw." },
    { name: "Discovered check", tag: "Win the queen", goal: "Win the black queen with a discovered check.", fen: "4k3/8/2q5/4N3/8/8/8/4R1K1 w - - 0 1",
      line: ["e5c6"], done: "Nxc6+! The knight takes the queen and uncovers the rook's check on e8 at the same time." },
    { name: "Ladder mate", tag: "Mate in 1", goal: "Deliver checkmate in one move.", fen: "7k/R7/1R6/8/8/8/8/6K1 w - - 0 1",
      line: ["b6b8"], anyMate: true, done: "Rb8#. One rook cuts off the seventh rank, the other mates on the eighth." },
    { name: "Pinned queen", tag: "Win the queen", goal: "Win the pinned black queen.", fen: "3k4/8/8/3q4/8/8/8/3R2K1 w - - 0 1",
      line: ["d1d5"], done: "Rxd5+. The queen could not step off the d-file, so the rook simply takes it with check." },
    { name: "Knight fork, rook", tag: "Win the rook", goal: "Win the black rook.", fen: "r3k3/8/8/1N6/8/8/8/6K1 w - - 0 1",
      line: ["b5c7"], done: "Nc7+ forks the king on e8 and the rook on a8. The rook falls next." },
    { name: "Queen and king mate", tag: "Mate in 1", goal: "Deliver checkmate in one move.", fen: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1",
      line: ["f7g7"], anyMate: true, done: "Qg7#. Your king covers g7, so the black king has no square and no way to take the queen." },
  ];
  let pz = null, pzIndex = 0, pzList = PUZZLES;

  function setRealPuzzle(p) {
    if (!p) return;
    pzList = [p].concat(PUZZLES);
    pzIndex = 0;
    loadPuzzle(0);
  }

  function loadPuzzle(i) {
    pzIndex = ((i % pzList.length) + pzList.length) % pzList.length;
    const p = pzList[pzIndex], chess = new Chess(p.fen);
    pz = { p, chess, sel: null, step: 0, solved: false, busy: false, promo: null, flip: chess.turn() === "b" };
    $("#pz-name").textContent = p.name;
    $("#pz-chip").textContent = p.tag;
    $("#pz-turn").textContent = `Puzzle ${pzIndex + 1} of ${pzList.length}. ${chess.turn() === "w" ? "White" : "Black"} to move. ${p.goal} Tap a piece, then tap where it goes.`;
    $("#pz-msg").textContent = "";
    $("#pz-answer").textContent = "Answer";
    drawPuzzle();
  }
  function drawPuzzle() {
    const c = pz.chess;
    const dots = pz.sel ? c.moves({ square: pz.sel, verbose: true }).map((m) => m.to) : [];
    $("#pz-board").innerHTML = boardSVG(c.fen(), { flip: pz.flip, sel: pz.sel, dots });
  }
  function solved(msg, auto) {
    const cur = pz;
    pz.solved = true; pz.sel = null; pz.promo = null;
    $("#pz-msg").textContent = msg;
    $("#pz-answer").textContent = "Next puzzle";
    drawPuzzle();
    playSound("success");
    if (auto) setTimeout(() => { if (pz === cur) loadPuzzle(pzIndex + 1); }, 2200);
  }

  function tryMove(from, to, promo) {
    const c = pz.chess, want = pz.p.line[pz.step];
    const mv = c.move({ from, to, promotion: promo || "q" });
    pz.sel = null; pz.promo = null;
    if (!mv) return drawPuzzle();
    const last = pz.step === pz.p.line.length - 1;
    const ok = from + to + (mv.promotion || "") === want || (last && pz.p.anyMate && c.in_checkmate());
    if (!ok) {
      c.undo();
      $("#pz-msg").textContent = `${mv.san} is not the move here. Try again.`;
      return drawPuzzle();
    }
    pz.step++;
    if (last) return solved(pz.p.done, true);
    $("#pz-msg").textContent = "Good move.";
    drawPuzzle();
    pz.busy = true;
    const cur = pz;
    setTimeout(() => replyOpponent(cur), 500);
  }
  function replyOpponent(cur) {
    if (pz !== cur || cur.solved) return;
    const u = cur.p.line[cur.step];
    const mv = cur.chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    cur.busy = false;
    if (!mv) return solved("This puzzle line couldn't continue. Tap Next puzzle.", false);
    cur.step++;
    $("#pz-msg").textContent = `${mv.color === "w" ? "White" : "Black"} replies ${mv.san}. Your move.`;
    drawPuzzle();
  }

  $("#pz-board").addEventListener("click", (e) => {
    const svg = $("#pz-board svg");
    if (!pz || pz.solved || pz.busy || !svg) return;
    const sq = squareAt(svg, e, pz.flip);
    if (!sq) return;
    const c = pz.chess, piece = c.get(sq);
    if (piece && piece.color === c.turn()) { pz.sel = sq; pz.promo = null; $("#pz-msg").textContent = ""; return drawPuzzle(); }
    if (!pz.sel) return;
    const from = pz.sel, mine = c.get(from);
    if (!c.moves({ square: from, verbose: true }).some((m) => m.to === sq)) { pz.sel = null; pz.promo = null; $("#pz-msg").textContent = ""; return drawPuzzle(); }
    if (mine.type === "p" && (sq[1] === "8" || sq[1] === "1")) {
      pz.promo = { from, to: sq };
      $("#pz-msg").innerHTML = "Promote to: " + [["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"]]
        .map(([k, n]) => `<button type="button" class="pbtn" data-promo="${k}">${n}</button>`).join(" ");
      return;
    }
    tryMove(from, sq);
  });
  $("#pz-msg").addEventListener("click", (e) => {
    const b = e.target.closest("[data-promo]");
    if (b && pz && pz.promo && !pz.solved) tryMove(pz.promo.from, pz.promo.to, b.dataset.promo);
  });
  $("#pz-reset").addEventListener("click", () => loadPuzzle(pzIndex));
  $("#pz-hint").addEventListener("click", () => {
    if (!pz || pz.solved || pz.busy) return;
    pz.sel = pz.p.line[pz.step].slice(0, 2); pz.promo = null;
    $("#pz-msg").textContent = "This is the piece to move.";
    drawPuzzle();
  });
  $("#pz-answer").addEventListener("click", () => {
    if (pz.solved) return loadPuzzle(pzIndex + 1);
    const c = new Chess(pz.p.fen), sans = [];
    for (const u of pz.p.line) { const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); if (mv) sans.push(mv.san); }
    pz.chess = c;
    solved(`Answer: ${sans.join(" ")}`, false);
  });

  function derive() {
    const games = state.games;
    const wins = games.filter((g) => outcome(g) === "win");
    const losses = games.filter((g) => outcome(g) === "loss");
    const draws = games.filter((g) => outcome(g) === "draw");
    const bigWin = [...wins].sort((a, b) => b.oppRating - a.oppRating)[0] || null;
    const fastMate = wins.filter((g) => g.mate).sort((a, b) => a.myMoves - b.myMoves)[0] || null;
    let bestAcc = null; const accs = [], brill = [];
    for (const g of games) {
      const r = state.results[g.url];
      if (!r || r.failed) continue;
      if (r.accuracy != null) { accs.push(r.accuracy); if (!bestAcc || r.accuracy > bestAcc.acc) bestAcc = { g, acc: r.accuracy }; }
      for (const b of r.brilliants || []) brill.push({ g, b });
    }
    brill.sort((x, y) => (y.b.deficit - x.b.deficit) || (y.b.wa - x.b.wa));
    const avgAcc = accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : null;
    return { wins, losses, draws, bigWin, fastMate, bestAcc, brill, avgAcc };
  }

  const dateOf = (g) => (g.ended ? new Date(g.ended * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
  const meta = (g) => `${cap(g.timeClass)}${g.ended ? ", " + dateOf(g) : ""}`;
  const link = (g) => `<a href="${esc(g.url)}" target="_blank" rel="noopener">Open the game on chess.com</a>`;
  const boardOnly = (fen, x) => `<div class="board">${boardSVG(fen, x || {})}</div>`;

  function reviewBoard(g) {
    return `<div class="board" data-board="1">${boardSVG(g.finalFen, { flip: g.me === "black" })}</div>
      <div class="game-nav" data-html2canvas-ignore="true">
        <button type="button" data-step="-1" aria-label="Previous move">‹</button>
        <span class="review-text">Final position</span>
        <button type="button" data-step="1" aria-label="Next move">›</button>
      </div>`;
  }

  function ratingChart(list) {
    const W = 300, H = 110, pad = 10;
    const vals = list.map((g) => g.myRating);
    const lo = Math.min.apply(null, vals) - 12, hi = Math.max.apply(null, vals) + 12;
    const span = hi - lo || 1;
    const x = (i) => pad + (vals.length === 1 ? (W - 2 * pad) / 2 : (i * (W - 2 * pad)) / (vals.length - 1));
    const y = (v) => H - pad - ((v - lo) / span) * (H - 2 * pad);
    const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const peakIdx = vals.indexOf(Math.max.apply(null, vals));
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Your rating across these games">
      <line class="rating-grid" x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" vector-effect="non-scaling-stroke" />
      <polyline class="rating-line" points="${pts}" vector-effect="non-scaling-stroke" />
      <circle class="rating-peak" cx="${x(peakIdx).toFixed(1)}" cy="${y(vals[peakIdx]).toFixed(1)}" r="3.5" vector-effect="non-scaling-stroke" />
    </svg>`;
  }

  const END_LABEL = { checkmate: "Checkmate", resign: "Resignation", time: "Timeout", draw: "Draw", other: "Other" };
  function tallyEnds(list) {
    const t = { checkmate: 0, resign: 0, time: 0, draw: 0, other: 0 };
    for (const g of list) t[g.termination] = (t[g.termination] || 0) + 1;
    return t;
  }
  function endBarHTML(title, t) {
    const order = ["checkmate", "resign", "time", "draw", "other"];
    const total = order.reduce((a, k) => a + t[k], 0);
    if (!total) return `<div class="end-block"><div class="end-head"><span>${title}</span><span>—</span></div><div class="end-bar"></div></div>`;
    const segs = order.filter((k) => t[k]).map((k) => `<span class="end-seg ${k}" style="width:${((t[k] / total) * 100).toFixed(1)}%"></span>`).join("");
    const legend = order.filter((k) => t[k]).map((k) => `<span><i class="lg ${k}"></i>${END_LABEL[k]} ${Math.round((t[k] / total) * 100)}%</span>`).join("");
    return `<div class="end-block"><div class="end-head"><span>${title}</span><span>${total} games</span></div>
      <div class="end-bar">${segs}</div><div class="end-legend">${legend}</div></div>`;
  }

  function streaks(games) {
    const chrono = games.slice().sort((a, b) => (a.ended || 0) - (b.ended || 0));
    let curW = 0, curL = 0, bestW = 0, bestL = 0;
    let afterLoss = 0, afterLossWins = 0, prevLoss = false;
    for (const g of chrono) {
      const o = outcome(g);
      if (o === "win") { curW++; curL = 0; } else if (o === "loss") { curL++; curW = 0; } else { curW = 0; curL = 0; }
      bestW = Math.max(bestW, curW); bestL = Math.max(bestL, curL);
      if (prevLoss) { afterLoss++; if (o === "win") afterLossWins++; }
      prevLoss = o === "loss";
    }
    return { bestW, bestL, afterLoss, afterLossWins };
  }
  function adviceFor(stk) {
    const p = stk.afterLoss ? Math.round((stk.afterLossWins / stk.afterLoss) * 100) : null;
    if (stk.bestL >= 3) return `Your longest slide was ${stk.bestL} losses in a row. After two losses, take a 15-minute break and come back with a clear head.`;
    if (p != null && stk.afterLoss >= 3) {
      if (p >= 55) return `You win ${p}% of the games right after a loss. Losing doesn't tilt you — keep playing your normal game.`;
      return `You win only ${p}% of the games right after a loss. When you drop one, take a short break before queueing again.`;
    }
    return "Not enough games here to spot a pattern yet. Play a few more and this slide fills in.";
  }

  function slides() {
    const games = state.games, n = games.length;
    const d = derive();
    const chrono = games.slice().sort((a, b) => (a.ended || 0) - (b.ended || 0));
    const S = [];

    S.push({
      t: "Your recent chess", cls: "bg-green",
      h: `${n} games analyzed.`,
      m: `Based on your last games${d.avgAcc != null ? `, ${d.avgAcc.toFixed(1)}% average accuracy` : ""}. Swipe for the full story.`,
      b: `<div class="stat-grid">
        <div class="stat-box"><span class="stat-number">${d.wins.length}</span><span class="stat-label">won</span></div>
        <div class="stat-box"><span class="stat-number">${d.draws.length}</span><span class="stat-label">drawn</span></div>
        <div class="stat-box"><span class="stat-number">${d.losses.length}</span><span class="stat-label">lost</span></div>
      </div>`,
    });

    const st = state.stats;
    const allW = st ? st.win : d.wins.length;
    const allL = st ? st.loss : d.losses.length;
    const allD = st ? st.draw : d.draws.length;
    const allN = st ? st.total : n;
    S.push({
      t: st ? "All-time record" : "This recap", cls: "bg-sand",
      h: `${allN.toLocaleString()} games`,
      m: st ? `Every rated game on chess.com. You win ${pct(allW, allN)}% of them${st.best ? `, with a peak rating of ${st.best.rating}` : ""}.` : "Counting the games in this recap.",
      b: `<div class="stat-grid">
        <div class="stat-box"><span class="stat-number">${allW.toLocaleString()}</span><span class="stat-label">Wins</span></div>
        <div class="stat-box"><span class="stat-number">${allD.toLocaleString()}</span><span class="stat-label">Draws</span></div>
        <div class="stat-box"><span class="stat-number">${allL.toLocaleString()}</span><span class="stat-label">Losses</span></div>
      </div>`,
    });

    const rated = chrono.filter((g) => g.myRating > 0);
    if (rated.length >= 2) {
      const peak = rated.reduce((a, b) => (b.myRating > a.myRating ? b : a));
      const first = rated[0], last = rated[rated.length - 1];
      const diff = last.myRating - first.myRating;
      S.push({
        t: "Rating journey", cls: "bg-black",
        h: `Peak ${peak.myRating}`,
        m: `${rated.length} games from ${first.myRating} to ${last.myRating} (${diff >= 0 ? "+" : ""}${diff}). Your best was ${dateOf(peak)}.`,
        b: `<div class="rating-chart">${ratingChart(rated)}</div>`,
      });
    } else {
      S.push({ t: "Rating journey", cls: "bg-black", h: "Not enough rated games", m: "Play a few more and your rating curve will appear here." });
    }

    if (d.bigWin) {
      const g = d.bigWin, diff = g.oppRating - g.myRating;
      const mvs = Math.ceil(g.moves.length / 2);
      const how = g.mate ? "Checkmate" : g.termination === "time" ? "Won on time" : g.termination === "resign" ? "Won by resignation" : "Finished";
      S.push({
        t: "Biggest win", cls: "bg-beige",
        h: `${esc(g.oppName)}, rated ${g.oppRating}`,
        m: `${meta(g)}. ${how} in ${mvs} moves. You were rated ${g.myRating}, ${diff > 0 ? `${diff} below them` : diff < 0 ? `${-diff} above them` : "evenly matched"}. ${link(g)}`,
        b: reviewBoard(g), game: g,
      });
    } else {
      S.push({ t: "Biggest win", cls: "bg-beige", h: "No wins in these games", m: "" });
    }

    if (d.bestAcc) {
      const g = d.bestAcc.g;
      S.push({
        t: "Your most accurate game", cls: "bg-offwhite",
        h: `${d.bestAcc.acc.toFixed(1)}% vs ${esc(g.oppName)}`,
        m: `${meta(g)}, ${g.myMoves} moves, ${{ win: "a win", draw: "a draw", loss: "a loss" }[outcome(g)]}. ${link(g)}`,
        b: reviewBoard(g), game: g,
      });
    } else {
      S.push({ t: "Your most accurate game", cls: "bg-offwhite", h: "Unavailable", m: state.engineFailed ? "The engine didn't load." : "Not enough analysed moves." });
    }

    if (d.brill.length) {
      const c = d.brill[0], more = d.brill.slice(1, 5).map((x) => `${x.b.moveNo}. ${esc(x.b.san)}`).join(", ");
      S.push({
        t: "Brilliant moves", cls: "bg-green",
        h: `${d.brill.length} found`,
        m: `Best one: move ${c.b.moveNo}, ${esc(c.b.san)} against ${esc(c.g.oppName)}. You gave up about ${c.b.deficit} points of material and the engine still liked your position.${more ? ` Also: ${more}.` : ""} ${link(c.g)}`,
        b: reviewBoard(c.g), game: c.g,
      });
    } else {
      S.push({ t: "Brilliant moves", cls: "bg-green", h: state.engineFailed ? "Unavailable" : "None this time", m: state.engineFailed ? "The engine didn't load." : "They are rare: a real sacrifice that also holds up." });
    }

    if (d.fastMate) {
      const g = d.fastMate;
      S.push({
        t: "Fastest checkmate", cls: "bg-black",
        h: `Mated ${esc(g.oppName)} in ${g.myMoves} moves`,
        m: `${meta(g)}, you played ${g.me}. ${link(g)}`,
        b: reviewBoard(g), game: g,
      });
    } else {
      S.push({ t: "Fastest checkmate", cls: "bg-black", h: "No mates", m: "You didn't win by checkmate in these games." });
    }

    const winTally = tallyEnds(d.wins), lossTally = tallyEnds(d.losses);
    const winTop = Object.keys(winTally).filter((k) => winTally[k]).sort((a, b) => winTally[b] - winTally[a])[0];
    S.push({
      t: "How games end", cls: "bg-sand",
      h: d.wins.length ? `Wins mostly by ${(END_LABEL[winTop] || "checkmate").toLowerCase()}` : "No wins in this sample",
      m: "How your wins finished, and how opponents beat you.",
      b: endBarHTML("Your wins", winTally) + endBarHTML("Their wins", lossTally),
    });

    const stk = streaks(games);
    S.push({
      t: "Streaks & advice", cls: "bg-offwhite",
      h: `${stk.bestW}-game win streak`,
      m: adviceFor(stk),
      b: `<div class="stat-grid">
        <div class="stat-box"><span class="stat-number">${stk.bestW}</span><span class="stat-label">Longest win streak</span></div>
        <div class="stat-box"><span class="stat-number">${stk.bestL}</span><span class="stat-label">Longest losing run</span></div>
      </div>`,
    });

    return S;
  }

  // Where people land when a recap is shared. Prefer the live site we are on,
  // and fall back to the known public address when running locally.
  const SITE_NAME = "KnightsWatch";
  const SITE_FALLBACK = "https://fifteen-pro-qu9z.vercel.app/";
  function siteUrl() {
    const h = location.hostname;
    if (!/^https?:$/.test(location.protocol) || /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(h)) return SITE_FALLBACK;
    return location.origin + location.pathname.replace(/[^/]*$/, "");
  }
  const PROMO = `Recap made with ${SITE_NAME} \u2014 free chess.com recaps for any player: ${siteUrl()}`;

  const STORY_MS = 7000, TAP_MS = 320;
  let slideData = [], cur = 0, count = 0;
  let playing = false, pos = 0, lastTick = 0, raf = 0, endOpen = false, press = null;

  const barsEl = $("#bars"), stageEl = $("#stage"), endEl = $("#story-end"), hintEl = $("#story-hint");
  const HINT = "Hold to pause · tap for the next card";
  const note = (msg) => { if (hintEl) hintEl.textContent = msg; };

  function paintBars() {
    const frac = clamp(pos / STORY_MS, 0, 1) * 100;
    [].slice.call(barsEl.children).forEach((b, i) => {
      b.style.setProperty("--fill", i < cur ? "100%" : i === cur ? `${frac.toFixed(2)}%` : "0%");
      b.setAttribute("aria-current", i === cur ? "true" : "false");
    });
  }

  function showCard(i) {
    [].slice.call(stageEl.children).forEach((s, j) => {
      s.classList.toggle("on", j === i);
      s.setAttribute("aria-hidden", j === i ? "false" : "true");
    });
    paintBars();
  }

  function frame(now) {
    raf = 0;
    if (!playing) return;
    if (!lastTick) lastTick = now;
    pos += Math.min(now - lastTick, 250);
    lastTick = now;
    if (pos >= STORY_MS) { pos = STORY_MS; paintBars(); advance(true); }
    else paintBars();
    if (playing && !raf) raf = requestAnimationFrame(frame);
  }
  function play() {
    if (playing || endOpen || document.hidden) return;
    playing = true; lastTick = 0; note(HINT);
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function pause() {
    if (!playing) return;
    playing = false; lastTick = 0;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    note("Paused · let go to keep going");
  }

  function go(i, silent) {
    const next = clamp(i, 0, count - 1);
    if (next !== cur && !silent) playSound("swipe");
    cur = next; pos = 0;
    showCard(cur);
    if (!endOpen) play();
  }
  function advance(silent) {
    if (endOpen) return;
    if (cur >= count - 1) { pos = STORY_MS; paintBars(); endStory(); return; }
    go(cur + 1, silent);
  }
  function endStory() {
    pause();
    endOpen = true;
    endEl.hidden = false;
    if (hintEl) hintEl.hidden = true;
    playSound("success");
  }

  function buildStory() {
    slideData = slides(); count = slideData.length; cur = 0; pos = 0; endOpen = false;
    endEl.hidden = true; if (hintEl) hintEl.hidden = false;
    stageEl.innerHTML = slideData.map((s, i) => `
      <section class="slide ${s.cls || ""}" data-i="${i}" aria-hidden="true">
        <div class="slide-inner">
          <p class="eyebrow">${s.t}</p>
          <h3 class="headline">${s.h}</h3>
          ${s.m ? `<p class="meta">${s.m}</p>` : ""}
          <div class="slide-content">${s.b || ""}</div>
          <p class="slide-credit" aria-hidden="true"><span>\u265e</span>${SITE_NAME}</p>
        </div>
      </section>`).join("");
    barsEl.innerHTML = slideData.map((_, i) => `<button type="button" data-go="${i}" aria-current="false" aria-label="Card ${i + 1} of ${count}"><i></i></button>`).join("");
    slideData.forEach((s, i) => { if (s.game) { s.ply = s.game.moves.length; renderReview(i); } });
    show("story");
    showCard(0);
    play();
  }

  function closeStory() {
    playing = false; lastTick = 0;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    endOpen = false; endEl.hidden = true;
    show("analyze");
  }

  function renderReview(i) {
    const s = slideData[i];
    if (!s || !s.game) return;
    const g = s.game;
    const el = document.querySelector(`#stage .slide[data-i="${i}"]`);
    if (!el) return;
    const boardEl = el.querySelector("[data-board]");
    if (!boardEl) return;
    s.ply = clamp(typeof s.ply === "number" ? s.ply : g.moves.length, 0, g.moves.length);
    const mv = s.ply > 0 ? g.moves[s.ply - 1] : null;
    boardEl.innerHTML = boardSVG(g.fens[s.ply] || START_FEN, {
      flip: g.me === "black", from: mv ? mv.from : null, to: mv ? mv.to : null,
    });
    const label = el.querySelector(".review-text");
    if (label) {
      label.textContent = s.ply === 0 ? "Start position"
        : `Move ${Math.ceil(s.ply / 2)}${s.ply % 2 ? "." : "\u2026"} ${mv.san}${s.ply === g.moves.length ? " \u00b7 final" : ""}`;
    }
  }
  function reviewStep(i, delta) {
    const s = slideData[i];
    if (!s || !s.game) return;
    s.ply = clamp((typeof s.ply === "number" ? s.ply : s.game.moves.length) + delta, 0, s.game.moves.length);
    renderReview(i);
  }

  barsEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (b) go(Number(b.dataset.go));
  });

  document.addEventListener("keydown", (e) => {
    if (views.story.hidden) return;
    if (endOpen) { if (e.key === "Escape") closeStory(); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); advance(false); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(cur - 1); }
    else if (e.key === " " || e.key === "Spacebar") { e.preventDefault(); if (playing) pause(); else play(); }
    else if (e.key === "Escape") closeStory();
  });

  stageEl.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (endOpen || e.target.closest("button, a, input, select, textarea")) return;
    press = { x: e.clientX, y: e.clientY, t: performance.now() };
    pause();
    try { stageEl.setPointerCapture(e.pointerId); } catch (_) {}
  });
  const release = (e, cancelled) => {
    if (!press) return;
    const dt = performance.now() - press.t;
    const far = Math.abs(e.clientX - press.x) > 14 || Math.abs(e.clientY - press.y) > 14;
    press = null;
    if (!cancelled && dt < TAP_MS && !far) advance(false); else play();
  };
  stageEl.addEventListener("pointerup", (e) => release(e, false));
  stageEl.addEventListener("pointercancel", (e) => release(e, true));
  stageEl.addEventListener("contextmenu", (e) => { if (!views.story.hidden) e.preventDefault(); });

  stageEl.addEventListener("click", (e) => {
    const step = e.target.closest("[data-step]");
    if (!step) return;
    const slide = step.closest(".slide");
    if (!slide) return;
    reviewStep(Number(slide.dataset.i), Number(step.dataset.step));
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { if (playing) pause(); }
    else if (!views.story.hidden && !endOpen) play();
  });

  function flash(btn, msg) {
    if (!btn) return;
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = msg;
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1800);
  }

  async function grabCard(i) {
    const slide = document.querySelector(`#stage .slide[data-i="${i}"]`);
    if (!slide || typeof html2canvas !== "function") return null;
    const w = slide.offsetWidth, h = slide.offsetHeight;
    const clone = slide.cloneNode(true);
    clone.style.cssText += `;position:fixed;left:-12000px;top:0;width:${w}px;height:${h}px;margin:0;transform:none;visibility:visible;opacity:1;transition:none;`;
    document.body.appendChild(clone);
    try {
      return await html2canvas(clone, { backgroundColor: null, scale: 2, logging: false, useCORS: true });
    } catch (_) {
      return null;
    } finally {
      clone.remove();
    }
  }
  function canvasBlob(canvas) {
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }

  // Caption used when a single card is shared: the headline plus the pitch.
  function captionFor(i) {
    const s = slideData[i];
    const n = state && state.games ? state.games.length : 0;
    const head = s ? s.h : "My chess.com recap";
    return `${head}\n${s && s.t ? `${s.t} \u00b7 ` : ""}chess.com recap of my last ${n || GAME_LIMIT} games\n\n${PROMO}`;
  }

  async function shareCard(btn) {
    const text = captionFor(cur);
    const canvas = await grabCard(cur);
    const blob = canvas ? await canvasBlob(canvas) : null;
    const file = blob ? new File([blob], `knightswatch-${state ? state.user : "recap"}-${cur + 1}.png`, { type: "image/png" }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], text }); return flash(btn, "Shared!"); }
      catch (e) { if (e && e.name === "AbortError") return flash(btn, "Cancelled"); }
    }
    if (navigator.share) {
      try { await navigator.share({ text, url: siteUrl() }); return flash(btn, "Shared!"); }
      catch (e) { if (e && e.name === "AbortError") return flash(btn, "Cancelled"); }
    }
    try {
      await navigator.clipboard.writeText(text);
      flash(btn, "Link copied");
    } catch (_) { flash(btn, "Couldn't share"); }
  }

  async function downloadCard() {
    const btn = $("#dl-btn");
    const canvas = await grabCard(cur);
    if (!canvas) { flash(btn, "Image library blocked"); return; }
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `knightswatch-${state ? state.user : "recap"}-${cur + 1}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      playSound("success");
      flash(btn, "Saved!");
    }, "image/png");
  }

  function recapText() {
    const d = derive(), L = [`My chess.com recap (last ${state.games.length} games)`];
    if (state.stats) L.push(`All-time: ${state.stats.win} wins, ${state.stats.draw} draws, ${state.stats.loss} losses`);
    if (d.bigWin) L.push(`Highest-rated win: ${d.bigWin.oppName} (${d.bigWin.oppRating})`);
    if (d.bestAcc) L.push(`Best accuracy: ${d.bestAcc.acc.toFixed(1)}% vs ${d.bestAcc.g.oppName}`);
    if (!state.engineFailed) L.push(`Brilliant moves: ${d.brill.length}`);
    if (d.fastMate) L.push(`Fastest checkmate: ${d.fastMate.myMoves} moves vs ${d.fastMate.oppName}`);
    L.push("", PROMO);
    return L.join("\n");
  }

  $("#open-story").addEventListener("click", buildStory);
  $("#close-story").addEventListener("click", closeStory);
  $("#dl-btn").addEventListener("click", downloadCard);
  $("#share-btn").addEventListener("click", (e) => { pause(); shareCard(e.currentTarget); });
  $("#share-end").addEventListener("click", async (e) => {
    const btn = e.currentTarget, text = recapText();
    if (navigator.share) {
      try { await navigator.share({ text, url: siteUrl() }); return flash(btn, "Shared!"); }
      catch (err) { if (err && err.name === "AbortError") return flash(btn, "Cancelled"); }
    }
    try { await navigator.clipboard.writeText(text); flash(btn, "Link copied"); }
    catch (_) { flash(btn, "Couldn't share"); }
  });
  const svBox = $("#short-video-box"), svEl = $("#short-video");
  if (svBox && svEl) {
    const showVideo = () => svBox.classList.add("has-video");
    svEl.addEventListener("loadeddata", () => { showVideo(); paintMute(); });
    svEl.addEventListener("canplay", showVideo);
    svEl.addEventListener("error", () => svBox.classList.remove("has-video"));
    if (svEl.readyState >= 2) showVideo();
  }
  $("#replay").addEventListener("click", () => {
    endOpen = false; endEl.hidden = true; if (hintEl) hintEl.hidden = false;
    cur = 0; pos = 0; showCard(0); play();
  });
  $("#again").addEventListener("click", () => {
    playing = false; lastTick = 0;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    endOpen = false; endEl.hidden = true;
    show("dash");
  });

  loadPuzzle(0);

  const params = new URLSearchParams(location.search);
  const q = params.get("username") || params.get("user");
  if (q) {
    $("#user").value = q;
    start(q.trim().toLowerCase());
  } else {
    try {
      const saved = JSON.parse(localStorage.getItem("kw-acct") || "null");
      if (saved && saved.username) $("#user").value = saved.username;
    } catch (_) {}
  }
})();   
