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
  const DRAWS = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const nextFrame = (fn) => (window.requestAnimationFrame ? window.requestAnimationFrame(fn) : setTimeout(fn, 16));

  let run = 0, pool = [], state = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  let audioCtx = null;
  function playSound(kind) {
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
  const summaryKey = (user, type, depth) => `chessrecap:v3:summary:${user}:${type}:${depth}`;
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
      return;
    }

    setStatus("Fetching your last 25 games from chess.com…");
    let raw, stats = null;
    try {
      [raw, stats] = await Promise.all([
        fetchGames(user, typeKey, 25),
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
    $("#pz-turn").textContent = `${chess.turn() === "w" ? "White" : "Black"} to move. ${p.goal} Tap a piece, then tap where it goes.`;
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
    
