/* =====================================================
   RECAP YOUR JOURNEY
   Enter a chess.com name, analyse the last 15 games in
   the browser, then watch the recap as a story.
   Needs: chess.js, board.js, engine.js, html2canvas.
   ===================================================== */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const idOk = () => !!$("page-recap");

  const CFG = { quick: { depth: 8, ms: 150 }, standard: { depth: 10, ms: 300 }, thorough: { depth: 12, ms: 700 } };
  const GAME_LIMIT = 15;
  const DRAWS = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  let run = 0, pool = [], state = null;

  function playSound() { /* the premium app owns the sound */ }
  function boardHTML(fen, opts) {
    return (typeof window.boardSVG === "function") ? window.boardSVG(fen, opts || {}) : "";
  }

  /* ---------------- chess.com data ---------------- */
  // Read the games straight from chess.com. Some networks and browsers are
  // blocked there, so the caller falls back to our own backend.
  async function fetchGamesDirect(user, type, limit) {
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

  // The same recent games from our backend, which reaches chess.com for us.
  async function fetchGamesBackend(user) {
    const res = await fetch("api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: user, action: "list" }),
    });
    if (res.status === 404) throw new Error("not-found");
    if (!res.ok) throw new Error("network");
    const j = await res.json();
    return (j.games || []).filter((g) => g.pgn).map((g) => {
      const mate = terminationOf(g.pgn) === "checkmate";
      const mine = { username: user, rating: g.myRating || 0, result: g.result };
      const opp = {
        username: g.opponent || "your opponent", rating: g.opponentRating || 0,
        result: g.result === "win" ? (mate ? "checkmated" : "resigned")
          : g.result === "draw" ? "agreed" : "win",
      };
      return {
        url: g.url, pgn: g.pgn, rules: "chess",
        time_class: g.timeClass || "", end_time: g.endTime || 0,
        white: g.color === "white" ? mine : opp,
        black: g.color === "white" ? opp : mine,
      };
    });
  }

  async function fetchGames(user, type, limit) {
    let list;
    try {
      list = await fetchGamesDirect(user, type, limit);
    } catch (err) {
      if (err.message === "not-found") throw err;
      list = await fetchGamesBackend(user);
    }
    return list
      .filter((g) => g.rules === "chess" && g.pgn && (type === "all" || g.time_class === type))
      .slice(0, limit);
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
      }));
    } catch (_) {}
  }

  /* ---------------- page bits ---------------- */
  const ROAD_TEXT = { wait: "Waiting", prog: "In progress", done: "Completed", na: "Unavailable" };
  function setRoad(k, st) {
    const li = document.querySelector(`#recap-road li[data-k="${k}"]`);
    if (!li) return;
    li.className = st === "na" ? "wait" : st;
    li.querySelector("small").textContent = ROAD_TEXT[st];
  }
  function setStatus(text, kind) {
    const el = $("recap-status");
    if (!el) return;
    el.textContent = text || "";
    el.className = "rc-status" + (kind ? " " + kind : "");
  }
  function landingError(text) {
    const el = $("recap-err");
    if (!el) return;
    el.textContent = text || ""; el.hidden = !text;
  }

  /* ---------------- start ---------------- */
  function savedName() {
    try {
      const acct = JSON.parse(localStorage.getItem("kw-acct") || "null");
      if (acct && acct.username) return acct.username;
    } catch (_) {}
    try { return localStorage.getItem("kw-chess-username") || ""; } catch (_) { return ""; }
  }
  function rememberName(name) {
    try {
      localStorage.setItem("kw-chess-username", name);
      localStorage.setItem("kw-acct", JSON.stringify({ provider: "chess", username: name }));
    } catch (_) {}
  }

  async function start(user) {
    if (!user) return;
    if (typeof Chess === "undefined") {
      landingError("chess.js did not load. Reload the page and try again.");
      return;
    }
    const myRun = ++run;
    pool.forEach((e) => e.terminate()); pool = [];
    rememberName(user);
    const typeKey = $("recap-type").value, depthKey = $("recap-depth").value;
    state = {
      user, games: [], results: {}, done: 0, total: 0, engineFailed: false, running: false,
      stats: null, cfg: CFG[depthKey], typeKey, depthKey,
    };
    landingError("");
    ["rating", "accuracy", "brilliant", "mate"].forEach((k) => setRoad(k, "wait"));
    $("recap-open").hidden = true;
    const badge = $("recap-badge"); if (badge) badge.hidden = true;
    $("recap-progress").hidden = false; $("recap-progress").removeAttribute("value");
    setStatus("Checking for a saved recap…");

    const cached = loadSummary(user, typeKey, depthKey);
    if (cached) {
      state.games = cached.games;
      state.results = cached.results || {};
      state.stats = cached.stats || null;
      state.total = state.games.length;
      state.done = state.total;
      $("recap-progress").hidden = true;
      setRoad("rating", "done"); setRoad("mate", "done");
      if (cached.engineFailed) {
        setRoad("accuracy", "na"); setRoad("brilliant", "na");
        setStatus("Loaded your saved recap. Engine data was unavailable when it was saved.", "bad");
      } else {
        setRoad("accuracy", "done"); setRoad("brilliant", "done");
        setStatus("Loaded your saved recap — no new analysis needed.", "ok");
      }
      showBadge();
      $("recap-open").hidden = false;
      openStoryIfHere();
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
      landingError(err.message === "not-found"
        ? `There is no chess.com player called "${user}".`
        : "Could not reach chess.com. Check your connection and try again.");
      return;
    }
    if (myRun !== run) return;

    state.stats = stats;
    state.games = raw.map((g) => parseGame(g, user)).filter(Boolean);
    if (!state.games.length) {
      landingError("No finished standard games found for that player and filter.");
      return;
    }
    state.total = state.games.length;
    for (const g of state.games) {
      const c = loadGameCache(g);
      if (c) { state.results[g.url] = c; state.done++; }
    }
    showBadge();
    setRoad("rating", "done"); setRoad("mate", "done");
    setRoad("accuracy", "prog"); setRoad("brilliant", "prog");
    state.running = true;
    update();
    await analyzeAll(myRun);
    if (myRun !== run) return;
    state.running = false;
    await finish();
  }

  function showBadge() {
    const d = derive();
    const el = $("recap-badge");
    if (!el) return;
    el.textContent = `@${state.user}: ${d.wins.length} wins, ${state.games.length} games`;
    el.hidden = false;
  }

  async function finish() {
    $("recap-progress").hidden = true;
    if (state.engineFailed) {
      setRoad("accuracy", "na"); setRoad("brilliant", "na");
      setStatus("The engine did not load, so accuracy and brilliant moves are missing. Your recap is ready anyway.", "bad");
    } else {
      setRoad("accuracy", "done"); setRoad("brilliant", "done");
      setStatus("✓ Recap ready", "ok");
    }
    saveSummary();
    $("recap-open").hidden = false;
    openStoryIfHere();
  }

  // Open the story as soon as the run is done, if the player still waits here.
  function openStoryIfHere() {
    const page = $("page-recap"), story = $("recap-story");
    if (!page || !page.classList.contains("active")) return;
    if (story && !story.hidden) return;
    buildStory();
  }

  function update() {
    if (!state || !state.running) return;
    const p = $("recap-progress");
    p.max = state.total; p.value = state.done;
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

  /* ---------------- numbers ---------------- */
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

  function reviewBoard(g) {
    return `<div class="rc-board" data-board="1">${boardHTML(g.finalFen, { flip: g.me === "black" })}</div>
      <div class="rc-game-nav" data-html2canvas-ignore="true">
        <button type="button" data-step="-1" aria-label="Previous move">‹</button>
        <span class="rc-review-text">Final position</span>
        <button type="button" data-step="1" aria-label="Next move">›</button>
      </div>`;
  }

  function ratingChart(list) {
    const W = 300, H = 110, pad = 10;
    const vals = list.map((g) => g.myRating);
    const lo = Math.min.apply(null, vals) - 12, hi = Math.max.apply(null, vals) + 12;
    const span = hi - lo || 1;
    const x = (i) => pad + (vals.length === 1 ? (W - 2 * pad) / 2 : (i * (W - 2 * pad)) / (vals.length - 1));
    const yv = (v) => H - pad - ((v - lo) / span) * (H - 2 * pad);
    const pts = vals.map((v, i) => `${x(i).toFixed(1)},${yv(v).toFixed(1)}`).join(" ");
    const peakIdx = vals.indexOf(Math.max.apply(null, vals));
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Your rating across these games">
      <line class="rc-grid" x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" vector-effect="non-scaling-stroke" />
      <polyline class="rc-line" points="${pts}" vector-effect="non-scaling-stroke" />
      <circle class="rc-peak" cx="${x(peakIdx).toFixed(1)}" cy="${yv(vals[peakIdx]).toFixed(1)}" r="3.5" vector-effect="non-scaling-stroke" />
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
    if (!total) return `<div class="rc-end-block"><div class="rc-end-head"><span>${title}</span><span>—</span></div><div class="rc-end-bar"></div></div>`;
    const segs = order.filter((k) => t[k]).map((k) => `<span class="rc-seg ${k}" style="width:${((t[k] / total) * 100).toFixed(1)}%"></span>`).join("");
    const legend = order.filter((k) => t[k]).map((k) => `<span><i class="rc-lg ${k}"></i>${END_LABEL[k]} ${Math.round((t[k] / total) * 100)}%</span>`).join("");
    return `<div class="rc-end-block"><div class="rc-end-head"><span>${title}</span><span>${total} games</span></div>
      <div class="rc-end-bar">${segs}</div><div class="rc-legend">${legend}</div></div>`;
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
      if (p >= 55) return `You win ${p}% of the games right after a loss. Losing does not tilt you — keep playing your normal game.`;
      return `You win only ${p}% of the games right after a loss. When you drop one, take a short break before you queue again.`;
    }
    return "Not enough games here to spot a pattern yet. Play a few more and this card fills in.";
  }

  /* ---------------- the story cards ---------------- */
  function slides() {
    const games = state.games, n = games.length;
    const d = derive();
    const chrono = games.slice().sort((a, b) => (a.ended || 0) - (b.ended || 0));
    const S = [];

    S.push({
      t: "Your recent chess", cls: "bg-green",
      h: `${n} games analyzed.`,
      m: `Based on your last games${d.avgAcc != null ? `, ${d.avgAcc.toFixed(1)}% average accuracy` : ""}. Swipe for the full story.`,
      b: `<div class="rc-stats">
        <div class="rc-box"><span class="rc-num">${d.wins.length}</span><span class="rc-lab">won</span></div>
        <div class="rc-box"><span class="rc-num">${d.draws.length}</span><span class="rc-lab">drawn</span></div>
        <div class="rc-box"><span class="rc-num">${d.losses.length}</span><span class="rc-lab">lost</span></div>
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
      b: `<div class="rc-stats">
        <div class="rc-box"><span class="rc-num">${allW.toLocaleString()}</span><span class="rc-lab">Wins</span></div>
        <div class="rc-box"><span class="rc-num">${allD.toLocaleString()}</span><span class="rc-lab">Draws</span></div>
        <div class="rc-box"><span class="rc-num">${allL.toLocaleString()}</span><span class="rc-lab">Losses</span></div>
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
        b: `<div class="rc-chart">${ratingChart(rated)}</div>`,
      });
    } else {
      S.push({ t: "Rating journey", cls: "bg-black", h: "Not enough rated games", m: "Play a few more and your rating curve will appear here." });
    }

    if (d.bigWin) {
      const g = d.bigWin, diff = g.oppRating - g.myRating;
      const how = g.mate ? "Checkmate" : g.termination === "time" ? "Won on time" : g.termination === "resign" ? "Won by resignation" : "Finished";
      S.push({
        t: "Biggest win", cls: "bg-beige",
        h: `${esc(g.oppName)}, rated ${g.oppRating}`,
        m: `${meta(g)}. ${how} in ${g.myMoves} moves. You were rated ${g.myRating}, ${diff > 0 ? `${diff} below them` : diff < 0 ? `${-diff} above them` : "evenly matched"}. ${link(g)}`,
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
      S.push({ t: "Your most accurate game", cls: "bg-offwhite", h: "Unavailable", m: state.engineFailed ? "The engine did not load." : "Not enough analysed moves." });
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
      S.push({ t: "Brilliant moves", cls: "bg-green", h: state.engineFailed ? "Unavailable" : "None this time", m: state.engineFailed ? "The engine did not load." : "They are rare: a real sacrifice that also holds up." });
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
      S.push({ t: "Fastest checkmate", cls: "bg-black", h: "No mates", m: "You did not win by checkmate in these games." });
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
      b: `<div class="rc-stats">
        <div class="rc-box"><span class="rc-num">${stk.bestW}</span><span class="rc-lab">Longest win streak</span></div>
        <div class="rc-box"><span class="rc-num">${stk.bestL}</span><span class="rc-lab">Longest losing run</span></div>
      </div>`,
    });

    return S;
  }

  const SITE_NAME = "KnightsWatch";
  const SITE_FALLBACK = "https://fifteen-pro-qu9z.vercel.app/";
  function siteUrl() {
    const h = location.hostname;
    if (!/^https?:$/.test(location.protocol) || /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(h)) return SITE_FALLBACK;
    return location.origin + location.pathname.replace(/[^/]*$/, "");
  }
  const PROMO = `Recap made with ${SITE_NAME} — free chess.com recaps for any player: ${siteUrl()}`;

  /* ---------------- the story player ---------------- */
  const STORY_MS = 7000, TAP_MS = 320;
  let slideData = [], cur = 0, count = 0;
  let playing = false, pos = 0, lastTick = 0, raf = 0, endOpen = false, press = null;

  const barsEl = $("rc-bars"), stageEl = $("rc-stage"), endEl = $("rc-end"), hintEl = $("rc-hint");
  const HINT = "Hold to pause · tap for the next card";
  const note = (msg) => { if (hintEl) hintEl.textContent = msg; };

  function paintBars() {
    if (!barsEl) return;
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

  function openStoryView() {
    const story = $("recap-story");
    if (story) story.hidden = false;
    document.body.style.overflow = "hidden";
  }
  function closeStoryView() {
    const story = $("recap-story");
    if (story) story.hidden = true;
    document.body.style.overflow = "";
  }

  function buildStory() {
    if (!stageEl || !endEl) return;
    slideData = slides(); count = slideData.length; cur = 0; pos = 0; endOpen = false;
    endEl.hidden = true; if (hintEl) hintEl.hidden = false;
    stageEl.innerHTML = slideData.map((s, i) => `
      <section class="rc-slide ${s.cls || ""}" data-i="${i}" aria-hidden="true">
        <div class="rc-inner">
          <p class="rc-eyebrow">${s.t}</p>
          <h3 class="rc-headline">${s.h}</h3>
          ${s.m ? `<p class="rc-meta">${s.m}</p>` : ""}
          <div class="rc-content">${s.b || ""}</div>
          <p class="rc-credit" aria-hidden="true"><span>♞</span>${SITE_NAME}</p>
        </div>
      </section>`).join("");
    barsEl.innerHTML = slideData.map((_, i) => `<button type="button" data-go="${i}" aria-current="false" aria-label="Card ${i + 1} of ${count}"><i></i></button>`).join("");
    slideData.forEach((s, i) => { if (s.game) { s.ply = s.game.moves.length; renderReview(i); } });
    openStoryView();
    showCard(0);
    play();
  }

  function closeStory() {
    playing = false; lastTick = 0;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    endOpen = false; endEl.hidden = true;
    closeStoryView();
  }

  function renderReview(i) {
    const s = slideData[i];
    if (!s || !s.game || !stageEl) return;
    const g = s.game;
    const el = stageEl.querySelector(`.rc-slide[data-i="${i}"]`);
    if (!el) return;
    const boardEl = el.querySelector("[data-board]");
    if (!boardEl) return;
    s.ply = clamp(typeof s.ply === "number" ? s.ply : g.moves.length, 0, g.moves.length);
    const mv = s.ply > 0 ? g.moves[s.ply - 1] : null;
    boardEl.innerHTML = boardHTML(g.fens[s.ply] || START_FEN, {
      flip: g.me === "black", from: mv ? mv.from : null, to: mv ? mv.to : null,
    });
    const label = el.querySelector(".rc-review-text");
    if (label) {
      label.textContent = s.ply === 0 ? "Start position"
        : `Move ${Math.ceil(s.ply / 2)}${s.ply % 2 ? "." : "…"} ${mv.san}${s.ply === g.moves.length ? " · final" : ""}`;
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
    const story = $("recap-story");
    if (!story || story.hidden) return;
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
  stageEl.addEventListener("contextmenu", (e) => { if (stageEl && !$("recap-story").hidden) e.preventDefault(); });

  stageEl.addEventListener("click", (e) => {
    const step = e.target.closest("[data-step]");
    if (!step) return;
    const slide = step.closest(".rc-slide");
    if (!slide) return;
    reviewStep(Number(slide.dataset.i), Number(step.dataset.step));
  });

  document.addEventListener("visibilitychange", () => {
    const story = $("recap-story");
    if (document.hidden) { if (playing) pause(); }
    else if (story && !story.hidden && !endOpen) play();
  });

  /* ---------------- save and share ---------------- */
  function flash(btn, msg) {
    if (!btn) return;
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = msg;
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1800);
  }

  async function grabCard(i) {
    const slide = stageEl.querySelector(`.rc-slide[data-i="${i}"]`);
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
  const canvasBlob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, "image/png"));

  function captionFor(i) {
    const s = slideData[i];
    const n = state && state.games ? state.games.length : 0;
    const head = s ? s.h : "My chess.com recap";
    return `${head}\n${s && s.t ? `${s.t} · ` : ""}chess.com recap of my last ${n || GAME_LIMIT} games\n\n${PROMO}`;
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
    } catch (_) { flash(btn, "Could not share"); }
  }

  async function downloadCard() {
    const btn = $("rc-dl");
    const canvas = await grabCard(cur);
    if (!canvas) { flash(btn, "Image blocked"); return; }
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

  /* ---------------- wiring ---------------- */
  const form = $("recap-form");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    start($("recap-user").value.trim().toLowerCase());
  });
  $("recap-open").addEventListener("click", buildStory);
  $("rc-close").addEventListener("click", closeStory);
  $("rc-dl").addEventListener("click", downloadCard);
  $("rc-share").addEventListener("click", (e) => { pause(); shareCard(e.currentTarget); });
  $("rc-share-end").addEventListener("click", async (e) => {
    const btn = e.currentTarget, text = recapText();
    if (navigator.share) {
      try { await navigator.share({ text, url: siteUrl() }); return flash(btn, "Shared!"); }
      catch (err) { if (err && err.name === "AbortError") return flash(btn, "Cancelled"); }
    }
    try { await navigator.clipboard.writeText(text); flash(btn, "Link copied"); }
    catch (_) { flash(btn, "Could not share"); }
  });
  const svBox = $("rc-video-box"), svEl = $("rc-video");
  if (svBox && svEl) {
    const showVideo = () => svBox.classList.add("has-video");
    svEl.addEventListener("loadeddata", showVideo);
    svEl.addEventListener("canplay", showVideo);
    svEl.addEventListener("error", () => svBox.classList.remove("has-video"));
    if (svEl.readyState >= 2) showVideo();
  }
  $("rc-replay").addEventListener("click", () => {
    endOpen = false; endEl.hidden = true; if (hintEl) hintEl.hidden = false;
    cur = 0; pos = 0; showCard(0); play();
  });
  $("rc-again").addEventListener("click", () => {
    closeStory();
    const field = $("recap-user");
    if (field) field.focus();
  });
  $("rc-home").addEventListener("click", () => {
    closeStory();
    if (typeof window.closeRecap === "function") window.closeRecap();
  });

  /* ---------------- open and close the page ---------------- */
  window.openRecap = function () {
    if (!idOk()) return;
    if (typeof window.showPage === "function") window.showPage("page-recap");
    const field = $("recap-user");
    if (field && !field.value) field.value = savedName();
    window.scrollTo(0, 0);
  };
  window.closeRecap = function () {
    closeStoryView();
    if (typeof window.showPage === "function") window.showPage("page-dashboard");
  };

  // Prefill from the landing page or the last visit.
  const field = $("recap-user");
  const params = new URLSearchParams(location.search);
  const q = params.get("username") || params.get("user");
  if (field) field.value = q ? q : savedName();

  // The page has no running run yet.
  setStatus("Enter your chess.com name and run your recap.");
})();
