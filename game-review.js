/* KnightsWatch — Game Review.
   Paste a PGN, check every move with Stockfish in a web worker, then read the report.
   Nothing here touches the backend. The engine runs in the browser.

   Parts:
     1. small helpers and constants
     2. PGN reading and clock tags
     3. scoring, win chance and move classification
     4. the analysis run (engine loop, progress, cancel)
     5. the review screen (board, arrows, eval bar, graph, move list)
     6. the end report (blunders, strengths, three tips, spoken summary)
     7. the saved review cache in Supabase
     8. buttons, keys and start-up
*/
(function () {
  'use strict';

  // ---------------------------------------------------------------- 1. basics
  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const MATE_CP = 10000;          // every mate score is capped near this number
  const MATE_LIMIT = 9000;        // above this, the position is a forced mate
  const MAX_PLIES = 200;          // the check stops here on a very long game
  const MOVE_TIME_MS = 3000;      // one position may not take longer

  const LABELS = {
    brilliant: { icon: '!!', text: 'Brilliant' },
    great: { icon: '!', text: 'Great' },
    best: { icon: '\u2605', text: 'Best' },
    good: { icon: '\u2713', text: 'Good' },
    inaccuracy: { icon: '?!', text: 'Inaccuracy' },
    mistake: { icon: '?', text: 'Mistake' },
    blunder: { icon: '??', text: 'Blunder' }
  };

  const state = {
    pgn: '',
    side: 'w',            // the side we report on
    depth: 10,
    running: false,
    cancelled: false,
    engine: null,
    analysis: null,       // the finished review
    report: null,         // the end report built from it
    ply: 0,               // position shown on the board
    arrows: true,
    spoke: false,
    sel: null,            // the square you picked to move a piece
    dots: [],             // squares that piece can go to
    trying: false,        // a try move is with the engine
    tryFen: null,         // the board after your own move
    tryInfo: null,        // { san, uci, color, basePly }
    tryResult: null       // { bestUci, replySan, cp }
  };

  const $ = (id) => document.getElementById(id);
  const on = (id) => { const el = $(id); return !!(el && el.classList.contains('active')); };
  const show = (el, yes) => { if (el) el.hidden = !yes; };
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const times = (n) => (n === 1 ? 'once' : n + ' times');

  function errorText(text) {
    const box = $('gr-error');
    if (!box) return;
    box.textContent = text || '';
    box.hidden = !text;
  }

  function note(text, showIt) {
    const box = $('gr-chesscom-note');
    if (!box) return;
    box.textContent = text || '';
    box.hidden = showIt === false;
  }

  // A short line in the report when the review could not reach the cloud.
  function saveNote(text) {
    const box = $('gr-save-note');
    if (!box) return;
    box.textContent = text || '';
    box.hidden = !text;
  }

  // ------------------------------------------------------ 2. PGN and clocks
  // Read the clock comments: {[%clk 0:02:59]} after a move.
  function parseClockTags(pgn) {
    const clocks = [];
    let ply = -1;
    const token = /\{[^}]*\}|[^\s{}]+/g;
    let m;
    while ((m = token.exec(String(pgn || '')))) {
      const tok = m[0];
      if (tok.charAt(0) === '{') {
        const c = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/.exec(tok);
        if (c && ply >= 0) clocks[ply] = Number(c[1]) * 3600 + Number(c[2]) * 60 + Number(c[3]);
        continue;
      }
      if (/^\[/.test(tok) || /^"/.test(tok)) continue;              // header line
      if (/^\d+\.+$/.test(tok)) continue;                            // move number
      if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;            // result
      if (/^[a-hKQRBNO]/.test(tok)) ply++;                           // a move
    }
    return clocks;
  }

  // Read the pasted PGN. Returns { ok, error } or the parsed game.
  function parsePgn(text) {
    const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!raw) return { ok: false, error: 'Paste a PGN first. Copy it from the game page and paste it above.' };
    if (typeof Chess === 'undefined') {
      return { ok: false, error: 'The chess library did not load. Check your connection and reload the page.' };
    }

    const reader = new Chess();
    let loaded = false;
    try { loaded = reader.load_pgn(raw); } catch (e) { loaded = false; }
    const sans = loaded ? reader.history() : [];
    if (!loaded || !sans.length) {
      return { ok: false, error: 'This PGN is not valid. It must hold real moves, like "1. e4 e5 2. Nf3".' };
    }

    // Replay from the start, so every move has its position.
    const game = new Chess();
    const moves = [];
    for (let i = 0; i < sans.length; i++) {
      const fenBefore = game.fen();
      let mv = null;
      try { mv = game.move(sans[i]); } catch (e) { mv = null; }
      if (!mv) {
        return { ok: false, error: `Move ${i + 1} (${sans[i]}) is not legal in this game. Check the PGN.` };
      }
      moves.push({
        ply: i,
        moveNumber: Math.floor(i / 2) + 1,
        color: mv.color,
        san: mv.san,
        uci: mv.from + mv.to + (mv.promotion || ''),
        piece: mv.piece,
        captured: mv.captured || '',
        fenBefore,
        fenAfter: game.fen()
      });
    }

    let headers = {};
    try { headers = reader.header() || {}; } catch (e) { headers = {}; }

    return {
      ok: true,
      headers,
      moves,
      clocks: parseClockTags(raw),
      startFen: START_FEN,
      result: headers.Result || '*'
    };
  }

  // The board at one position of the review.
  function gameAtPly(analysis, ply) {
    const game = new Chess(analysis.startFen || START_FEN);
    const last = clamp(ply, 0, analysis.moves.length);
    for (let i = 0; i < last; i++) {
      try { game.move(analysis.moves[i].san); } catch (e) { break; }
    }
    return game;
  }

  // ------------------------------------------------- 3. scoring and classes
  // White's win chance in percent.
  function winChance(cp) {
    const x = clamp(cp, -1000, 1000);
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * x)) - 1);
  }

  // How accurate one move was, from the win chance before and after it.
  function moveAccuracy(before, after) {
    return clamp(103.1668 * Math.exp(-0.04354 * (before - after)) - 3.1669, 0, 100);
  }

  function ownMaterial(chess, color) {
    let sum = 0;
    for (const row of chess.board()) {
      for (const sq of row) if (sq && sq.color === color) sum += PIECE_VALUE[sq.type];
    }
    return sum;
  }

  function nonPawnMaterial(fen) {
    let sum = 0;
    try {
      for (const row of new Chess(fen).board()) {
        for (const sq of row) {
          if (!sq || sq.type === 'p' || sq.type === 'k') continue;
          sum += PIECE_VALUE[sq.type];
        }
      }
    } catch (e) { return 31; }
    return sum;
  }

  function phaseOf(move) {
    if (move.moveNumber <= 10) return 'opening';
    if (move.moveNumber > 40 || nonPawnMaterial(move.fenBefore) <= 12) return 'endgame';
    return 'middlegame';
  }

  // Did the move leave a big piece where it can be taken for less?
  function sacrificeSize(move) {
    if (!move.piece || PIECE_VALUE[move.piece] < 3) return 0;
    let after;
    try { after = new Chess(move.fenAfter); } catch (e) { return 0; }
    const movedValue = PIECE_VALUE[move.piece];
    let best = 0;
    for (const reply of after.moves({ verbose: true })) {
      if (reply.to !== move.uci.slice(2, 4) || !reply.captured) continue;
      const attacker = PIECE_VALUE[reply.piece];
      if (attacker < movedValue) best = Math.max(best, movedValue - attacker);
    }
    return best;
  }

  function isForcing(move) {
    if (move.san.indexOf('+') !== -1 || move.san.indexOf('#') !== -1) return true;
    if (move.captured) return true;
    return move.san.indexOf('=') !== -1;
  }

  // Sensible thresholds. The win-chance drop matters most, because it shows
  // whether the move really changed the game.
  function classifyMove(info) {
    const { cpLoss, wpLoss, wpBefore, isBest, sacrifice, forcing, onlyMove } = info;
    if (onlyMove) return 'best';
    if (cpLoss <= 15) {
      if (isBest && sacrifice >= 2 && wpBefore < 92 && wpLoss <= 5) return 'brilliant';
      if (isBest && forcing && wpBefore >= 15 && wpBefore <= 85 && wpLoss <= 3) return 'great';
      return 'best';
    }
    if (wpLoss >= 25) return 'blunder';
    if (cpLoss <= 50) return 'good';
    if (cpLoss <= 100 && wpLoss <= 10) return 'inaccuracy';
    if (cpLoss <= 250) return 'mistake';
    return 'blunder';
  }

  // The value of a piece the mover left loose after their own move.
  function hangingValue(fenAfter, mover) {
    let game;
    try { game = new Chess(fenAfter); } catch (e) { return 0; }
    if (game.turn() === mover) return 0;
    let worst = 0;
    for (const reply of game.moves({ verbose: true })) {
      if (!reply.captured) continue;
      const victim = PIECE_VALUE[reply.captured];
      const attacker = PIECE_VALUE[reply.piece];
      if (attacker > victim) continue;
      game.move({ from: reply.from, to: reply.to, promotion: reply.promotion });
      const canRecapture = game.moves({ verbose: true }).some((m) => m.to === reply.to && m.captured);
      game.undo();
      if (!canRecapture) worst = Math.max(worst, victim);
    }
    return worst;
  }

  function mateFor(mover, position) {
    if (!position || position.mate === null || position.mate === undefined) return 0;
    return mover === 'w' ? position.mate : -position.mate;
  }

  function scoreFor(mover, position) {
    if (!position) return 0;
    return mover === 'w' ? position.cp : -position.cp;
  }

  // --------------------------------------------------- 4. the analysis run
  function updateProgress(done, total) {
    const fill = $('gr-bar-fill');
    const text = $('gr-progress-text');
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    if (fill) fill.style.width = pct + '%';
    if (text) {
      const moves = Math.max(0, done - 1);
      text.textContent = `Checked ${moves}/${total - 1} moves`;
    }
  }

  async function searchPosition(fen) {
    // A finished position needs no search.
    let local;
    try { local = new Chess(fen); } catch (e) { local = null; }
    if (local && local.game_over && local.game_over()) {
      const cp = local.in_checkmate() ? (local.turn() === 'w' ? -MATE_CP : MATE_CP) : 0;
      return { cp, mate: local.in_checkmate() ? 0 : null, uci: '', pv: [] };
    }
    const result = await state.engine.analyze(fen, state.depth, MOVE_TIME_MS);
    return { cp: clamp(result.cp, -MATE_CP, MATE_CP), mate: result.mate, uci: result.uci || '', pv: result.pv || [] };
  }

  function newCounts() {
    return {
      hanging: 0, missedMate: 0, missedCapture: 0, missedTactic: 0,
      timeTrouble: 0, blunders: 0, mistakes: 0, inaccuracies: 0
    };
  }

  function sanForUci(fen, uci) {
    const text = String(uci || '');
    if (!text) return '';
    try {
      const copy = new Chess(fen);
      const mv = copy.move({ from: text.slice(0, 2), to: text.slice(2, 4), promotion: text.slice(4, 5) || 'q' });
      return mv ? mv.san : text;
    } catch (e) { return text; }
  }

  // Turn the raw engine scores into one review object.
  function buildAnalysis(parsed, engines, depth) {
    const moves = parsed.moves;
    const clocks = parsed.clocks || [];
    const counts = { w: newCounts(), b: newCounts() };
    const phases = {
      w: { opening: { acc: 0, n: 0 }, middlegame: { acc: 0, n: 0 }, endgame: { acc: 0, n: 0 } },
      b: { opening: { acc: 0, n: 0 }, middlegame: { acc: 0, n: 0 }, endgame: { acc: 0, n: 0 } }
    };
    const totals = { w: { acc: 0, n: 0 }, b: { acc: 0, n: 0 } };

    moves.forEach((move) => {
      const mover = move.color;
      const before = scoreFor(mover, engines[move.ply]);
      const after = scoreFor(mover, engines[move.ply + 1]);
      const cpLoss = Math.max(0, before - after);
      const wpBefore = winChance(before);
      const wpAfter = winChance(after);
      const wpLoss = Math.max(0, wpBefore - wpAfter);
      const bestUci = engines[move.ply] ? engines[move.ply].uci : '';
      const isBest = !!bestUci && bestUci === move.uci;
      const sacrifice = isBest ? sacrificeSize(move) : 0;
      let onlyMove = false;
      try { onlyMove = new Chess(move.fenBefore).moves().length === 1; } catch (e) { onlyMove = false; }

      const cls = classifyMove({
        cpLoss, wpLoss, wpBefore, isBest, sacrifice,
        forcing: isForcing(move), onlyMove
      });

      const acc = onlyMove ? 100 : moveAccuracy(wpBefore, wpAfter);
      move.cpBefore = Math.round(before);
      move.cpAfter = Math.round(after);
      move.wpBefore = wpBefore;
      move.wpAfter = wpAfter;
      move.cpLoss = Math.round(cpLoss);
      move.wpLoss = wpLoss;
      move.acc = acc;
      move.cls = cls;
      move.bestUci = bestUci;
      move.bestSan = bestUci ? sanForUci(move.fenBefore, bestUci) : '';
      move.mateBefore = mateFor(mover, engines[move.ply]);
      move.mateAfter = mateFor(mover, engines[move.ply + 1]);
      move.clock = typeof clocks[move.ply] === 'number' ? clocks[move.ply] : null;

      totals[mover].acc += acc;
      totals[mover].n += 1;
      const phase = phaseOf(move);
      phases[mover][phase].acc += acc;
      phases[mover][phase].n += 1;

      const c = counts[mover];
      if (cls === 'blunder') c.blunders += 1;
      else if (cls === 'mistake') c.mistakes += 1;
      else if (cls === 'inaccuracy') c.inaccuracies += 1;

      if (cpLoss >= 80) {
        if (move.mateBefore > 0 && !(move.mateAfter > 0)) c.missedMate += 1;
        const bestSan = move.bestSan || '';
        if (bestSan.indexOf('x') !== -1 && move.san.indexOf('x') === -1) c.missedCapture += 1;
        if (bestSan.indexOf('+') !== -1 && move.san.indexOf('+') === -1 && move.san.indexOf('x') === -1) c.missedTactic += 1;
        const loose = hangingValue(move.fenAfter, mover);
        if (loose >= 3) { c.hanging += 1; move.hanging = loose; }
      }

      if (typeof move.clock === 'number' && move.clock <= 20 && cpLoss >= 50) c.timeTrouble += 1;
    });

    const accuracy = {
      w: totals.w.n ? totals.w.acc / totals.w.n : 0,
      b: totals.b.n ? totals.b.acc / totals.b.n : 0
    };
    ['w', 'b'].forEach((side) => {
      ['opening', 'middlegame', 'endgame'].forEach((phase) => {
        const p = phases[side][phase];
        p.avg = p.n ? p.acc / p.n : null;
      });
    });

    return {
      version: 1,
      createdAt: Date.now(),
      depth,
      pgnHash: '',
      headers: parsed.headers,
      result: parsed.result,
      startFen: parsed.startFen,
      moves,
      engines,
      accuracy,
      phases,
      counts
    };
  }

  function stopEngine() {
    if (state.engine) { try { state.engine.terminate(); } catch (e) {} }
    state.engine = null;
  }

  async function runAnalysis(parsed) {
    state.running = true;
    state.cancelled = false;
    stopEngine();
    show($('gr-progress-card'), true);
    show($('gr-review'), false);
    show($('gr-report'), false);
    errorText('');
    updateProgress(0, parsed.moves.length + 1);

    try {
      if (!window.createEngine) throw new Error('engine-missing');
      let created;
      try { created = await window.createEngine(); } catch (e) { throw new Error('engine-load'); }
      state.engine = created.engine;

      const fens = [parsed.moves[0].fenBefore].concat(parsed.moves.map((m) => m.fenAfter));
      const total = fens.length;
      const engines = [];

      for (let i = 0; i < total; i++) {
        if (state.cancelled) break;
        const position = await searchPosition(fens[i]);
        engines.push(position);
        updateProgress(i + 1, total);
        // Give the browser a moment, so the bar moves and the page stays alive.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      // The engine stays alive, so the board can answer your own try moves.
      if (state.cancelled) {
        show($('gr-progress-card'), false);
        note('Review cancelled. Nothing was saved.');
        return;
      }

      const analysis = buildAnalysis(parsed, engines, state.depth);
      analysis.pgnHash = hashPgn(state.pgn);
      state.analysis = analysis;
      state.report = buildReport(analysis, state.side);
      clearTry();
      state.ply = analysis.moves.length;

      show($('gr-progress-card'), false);
      show($('gr-review'), true);
      show($('gr-report'), true);
      renderReview();
      renderReport();
      saveReviewToCloud(analysis);
    } catch (err) {
      try { if (state.engine) state.engine.terminate(); } catch (e) {}
      state.engine = null;
      show($('gr-progress-card'), false);
      if (err && err.message === 'engine-load') {
        errorText('The Stockfish engine did not load. Check your connection, then try again.');
      } else if (err && err.message === 'engine-missing') {
        errorText('engine.js is missing, so the engine cannot start.');
      } else {
        errorText('The check stopped: ' + ((err && err.message) || 'unknown problem') + '. Try again.');
      }
    } finally {
      state.running = false;
    }
  }

  // ------------------------------------------------- 5. the review screen
  function squarePoint(square, orientation) {
    const file = FILES.indexOf(square.charAt(0));
    const rank = Number(square.charAt(1)) - 1;
    const x = orientation === 'w' ? file * 100 + 50 : (7 - file) * 100 + 50;
    const y = orientation === 'w' ? (7 - rank) * 100 + 50 : rank * 100 + 50;
    return { x, y };
  }

  const ARROW_BEST = '#a3ff12';   // the best move
  const ARROW_PLAYED = '#ff4d4d'; // the move that was played
  const ARROW_TRY = '#ffa733';    // a move you try on the board

  // The square that holds the keyboard focus in the review board.
  let boardFocus = 'e2';

  const PIECE_WORD = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

  // What a screen reader says for one square.
  function squareLabel(piece, square, selected, target) {
    let text = piece
      ? (piece.color === 'w' ? 'White ' : 'Black ') + PIECE_WORD[piece.type] + ' on ' + square
      : 'Empty square ' + square;
    if (selected) text += ', picked';
    if (target) text += ', you can move here';
    return text;
  }

  // Move the keyboard focus like the eye moves across the drawn board.
  function stepBoardFocus(square, key) {
    const dir = state.side === 'b' ? -1 : 1;
    let file = FILES.indexOf(square.charAt(0));
    let rank = Number(square.charAt(1)) - 1;
    if (key === 'ArrowRight') file += dir;
    else if (key === 'ArrowLeft') file -= dir;
    else if (key === 'ArrowUp') rank += dir;
    else if (key === 'ArrowDown') rank -= dir;
    else return;
    if (file < 0 || file > 7 || rank < 0 || rank > 7) return;
    boardFocus = FILES[file] + (rank + 1);
    const boardEl = $('gr-board');
    if (!boardEl) return;
    boardEl.querySelectorAll('.sq').forEach((el) => {
      el.tabIndex = el.dataset.square === boardFocus ? 0 : -1;
    });
    const cell = boardEl.querySelector(`.sq[data-square="${boardFocus}"]`);
    if (cell) cell.focus();
  }

  // Draw one arrow per item: [{ uci, color }]. Best move is green.
  function drawArrows(list) {
    const svg = $('gr-arrows');
    if (!svg) return;
    svg.innerHTML = '';
    if (!state.arrows || !list || !list.length) return;
    let defs = '';
    let lines = '';
    list.forEach((item, i) => {
      const uci = item && item.uci;
      if (!uci || uci.length < 4) return;
      const color = item.color || ARROW_BEST;
      const a = squarePoint(uci.slice(0, 2), state.side);
      const b = squarePoint(uci.slice(2, 4), state.side);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const x1 = a.x + ux * 32;
      const y1 = a.y + uy * 32;
      const x2 = b.x - ux * 34;
      const y2 = b.y - uy * 34;
      const head = 'gr-arrow-head-' + i;
      defs +=
        `<marker id="${head}" viewBox="0 0 10 10" refX="6" refY="5" ` +
        'markerWidth="4" markerHeight="4" orient="auto-start-reverse">' +
        `<path d="M 0 0 L 10 5 L 0 10 z" fill="${color}" opacity="0.9"></path></marker>`;
      lines +=
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" ` +
        `stroke="${color}" stroke-width="14" stroke-linecap="round" opacity="0.85" ` +
        `marker-end="url(#${head})"></line>`;
    });
    svg.innerHTML = '<defs>' + defs + '</defs>' + lines;
  }

  // The arrows for the position on the board.
  // At a bad move: red for what you played, green for what you should have played.
  function reviewArrows() {
    const analysis = state.analysis;
    if (!analysis) return [];
    if (state.tryInfo) {
      const list = [{ uci: state.tryInfo.uci, color: ARROW_TRY }];
      if (state.tryResult && state.tryResult.bestUci) {
        list.push({ uci: state.tryResult.bestUci, color: ARROW_BEST });
      }
      return list;
    }
    const played = state.ply > 0 ? analysis.moves[state.ply - 1] : null;
    const bad = played && (played.cls === 'inaccuracy' || played.cls === 'mistake' || played.cls === 'blunder');
    if (bad) {
      const before = analysis.engines[state.ply - 1] || {};
      return [
        { uci: played.uci, color: ARROW_PLAYED },
        { uci: played.bestUci || before.uci, color: ARROW_BEST }
      ];
    }
    const position = analysis.engines[state.ply];
    return position && position.uci ? [{ uci: position.uci, color: ARROW_BEST }] : [];
  }

  function badgeFor(cls) {
    const span = document.createElement('span');
    span.className = 'gr-badge ' + cls;
    span.textContent = (LABELS[cls] || LABELS.good).icon;
    span.setAttribute('aria-label', (LABELS[cls] || LABELS.good).text + ' move');
    span.title = (LABELS[cls] || LABELS.good).text + ' move';
    return span;
  }

  // The position on the board: your own try move, or the game at this ply.
  function displayedGame() {
    if (state.tryFen) {
      try { return new Chess(state.tryFen); } catch (e) { return null; }
    }
    return state.analysis ? gameAtPly(state.analysis, state.ply) : null;
  }

  function renderReviewBoard() {
    const boardEl = $('gr-board');
    if (!boardEl || !state.analysis) return;
    // The board is drawn again below. Keep the keyboard focus where it was.
    const active = document.activeElement;
    const keepFocus = active && active.dataset && boardEl.contains(active) ? active.dataset.square : '';
    const analysis = state.analysis;
    const trying = !!state.tryInfo;
    const game = displayedGame();
    if (!game) return;
    const board = game.board();
    const orientation = state.side;
    const lastMove = !trying && state.ply > 0 ? analysis.moves[state.ply - 1] : null;
    const lastSquares = trying && state.tryInfo
      ? [state.tryInfo.uci.slice(0, 2), state.tryInfo.uci.slice(2, 4)]
      : (lastMove ? [lastMove.uci.slice(0, 2), lastMove.uci.slice(2, 4)] : []);

    boardEl.innerHTML = '';
    const rows = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
    const cols = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

    for (const r of rows) {
      for (const c of cols) {
        const piece = board[r][c];
        const square = FILES[c] + (8 - r);
        const sq = document.createElement('div');
        sq.className = 'sq ' + ((r + c) % 2 === 0 ? 'light' : 'dark');
        sq.dataset.square = square;
        sq.tabIndex = square === boardFocus ? 0 : -1;
        if (lastSquares.indexOf(square) !== -1) sq.classList.add('last');

        if (piece) {
          const img = document.createElement('img');
          img.className = 'piece-img';
          img.alt = '';
          img.src = (typeof window.getPieceImage === 'function')
            ? window.getPieceImage(piece.color, piece.type)
            : `https://lichess1.org/assets/piece/cburnett/${piece.color}${piece.type.toUpperCase()}.svg`;
          img.onerror = () => {
            img.remove();
            const glyph = document.createElement('span');
            glyph.textContent = { k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F' }[piece.type] || '?';
            glyph.style.fontSize = 'clamp(20px, 5vw, 46px)';
            glyph.style.lineHeight = '1';
            sq.appendChild(glyph);
          };
          sq.appendChild(img);
        }

        if ((orientation === 'w' && r === 7) || (orientation === 'b' && r === 0)) {
          const fileLabel = document.createElement('span');
          fileLabel.className = 'coord file';
          fileLabel.textContent = FILES[c];
          sq.appendChild(fileLabel);
        }
        if ((orientation === 'w' && c === 0) || (orientation === 'b' && c === 7)) {
          const rankLabel = document.createElement('span');
          rankLabel.className = 'coord rank';
          rankLabel.textContent = 8 - r;
          sq.appendChild(rankLabel);
        }

        if (lastMove && square === lastMove.uci.slice(2, 4)) sq.appendChild(badgeFor(lastMove.cls));
        if (state.sel === square) sq.classList.add('hl');
        if (state.dots.indexOf(square) !== -1) {
          sq.classList.add(piece ? 'move-cap' : 'move-dot');
        }
        sq.setAttribute('role', 'button');
        sq.setAttribute('aria-label', squareLabel(piece, square, state.sel === square, state.dots.indexOf(square) !== -1));
        boardEl.appendChild(sq);
      }
    }

    drawArrows(reviewArrows());
    if (keepFocus) {
      boardFocus = keepFocus;
      const again = boardEl.querySelector(`.sq[data-square="${keepFocus}"]`);
      if (again) again.focus();
    }
  }

  function evalText(position) {
    if (!position) return '0.0';
    if (position.mate !== null && position.mate !== undefined) {
      const m = Math.abs(position.mate);
      if (m === 0) return '#';
      return (position.mate > 0 ? '#' : '-#') + m;
    }
    if (Math.abs(position.cp) >= MATE_LIMIT) return position.cp > 0 ? '#+' : '#-';
    const pawns = position.cp / 100;
    return (pawns > 0 ? '+' : '') + pawns.toFixed(1);
  }

  function renderEvalBar() {
    const position = state.analysis ? state.analysis.engines[state.ply] : null;
    const white = position ? winChance(position.cp) : 50;
    const bar = $('gr-evalbar-white');
    if (bar) bar.style.width = clamp(white, 2, 98).toFixed(0) + '%';
    const text = $('gr-eval-text');
    if (text) text.textContent = evalText(position);
  }

  function renderGraph() {
    const svg = $('gr-graph');
    if (!svg || !state.analysis) return;
    const engines = state.analysis.engines;
    const points = engines.map((position, i) => {
      const x = engines.length > 1 ? (i / (engines.length - 1)) * 100 : 0;
      const y = 40 - (winChance(position.cp) / 100) * 40;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    });
    const midX = engines.length > 1 ? (state.ply / (engines.length - 1)) * 100 : 0;
    svg.innerHTML =
      '<line x1="0" y1="20" x2="100" y2="20" stroke="#2a2e32" stroke-width="0.6" ' +
      'vector-effect="non-scaling-stroke"></line>' +
      `<polyline points="${points.join(' ')}" fill="none" stroke="#a3ff12" ` +
      'stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"></polyline>' +
      `<line x1="${midX.toFixed(2)}" y1="0" x2="${midX.toFixed(2)}" y2="40" stroke="#ffffff" ` +
      'stroke-width="0.8" opacity="0.55" vector-effect="non-scaling-stroke"></line>';
  }

  function renderMoveList() {
    const holder = $('gr-moves');
    if (!holder || !state.analysis) return;
    const moves = state.analysis.moves;
    holder.innerHTML = '';
    for (let i = 0; i < moves.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'gr-move-row';

      const num = document.createElement('span');
      num.className = 'gr-move-num';
      num.textContent = moves[i].moveNumber + '.';
      row.appendChild(num);

      [moves[i], moves[i + 1]].forEach((move) => {
        if (!move) { row.appendChild(document.createElement('span')); return; }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gr-move' + (state.ply === move.ply + 1 ? ' on' : '');
        const label = LABELS[move.cls] || LABELS.good;
        const icon = document.createElement('span');
        icon.className = 'icon ' + move.cls;
        icon.textContent = label.icon;
        icon.title = label.text;
        const san = document.createElement('span');
        san.className = 'san';
        san.textContent = move.san;
        btn.append(icon, san);
        btn.onclick = () => goToPly(move.ply + 1);
        row.appendChild(btn);
      });
      holder.appendChild(row);
    }
  }

  function renderCurrentMove() {
    const label = $('gr-current-move');
    if (!label) return;
    if (!state.analysis) { label.textContent = ''; return; }
    if (state.ply === 0) { label.textContent = 'Start position'; return; }
    const move = state.analysis.moves[state.ply - 1];
    const tag = LABELS[move.cls] || LABELS.good;
    const played = move.color === 'w' ? `${move.moveNumber}. ${move.san}` : `${move.moveNumber}... ${move.san}`;
    const other = move.bestSan && move.bestSan !== move.san ? `. Best was ${move.bestSan}.` : '.';
    label.textContent = `${played} — ${tag.text}` + other;
  }

  function renderReview() {
    renderReviewBoard();
    renderEvalBar();
    renderGraph();
    renderMoveList();
    renderCurrentMove();
    const noteEl = $('gr-depth-note');
    if (noteEl && state.analysis) {
      noteEl.textContent = `These are estimates at depth ${state.analysis.depth}. `
        + 'A deeper check is slower and closer to the truth.';
    }
  }

  // -------------------------------------- 5b. move a piece on the review board
  function tryNote(text, showIt) {
    const box = $('gr-try-note');
    if (!box) return;
    box.textContent = text || '';
    box.hidden = showIt === false || !text;
    const reset = $('gr-try-reset');
    if (reset) reset.hidden = !state.tryInfo;
  }

  function clearTry() {
    state.tryFen = null;
    state.tryInfo = null;
    state.tryResult = null;
    state.trying = false;
    state.sel = null;
    state.dots = [];
    tryNote('');
  }

  function handleBoardClick(event) {
    if (!state.analysis || state.trying) return;
    // After a failed check, wait for the reset button instead of guessing.
    if (state.tryInfo && !state.tryResult) {
      tryNote('Press "Back to the game" before you try another move.', true);
      return;
    }
    const cell = event.target && event.target.closest ? event.target.closest('.sq') : null;
    if (!cell || !cell.dataset) return;
    const square = cell.dataset.square;
    boardFocus = square;
    const game = displayedGame();
    if (!game) return;

    if (state.sel) {
      const legal = game.moves({ square: state.sel, verbose: true }).filter((m) => m.to === square);
      if (legal.length) { playTryMove(game, state.sel, square); return; }
      if (square === state.sel) { state.sel = null; state.dots = []; renderReviewBoard(); return; }
    }

    const piece = game.get(square);
    if (piece && piece.color === game.turn()) {
      state.sel = square;
      state.dots = game.moves({ square, verbose: true }).map((m) => m.to);
    } else {
      state.sel = null;
      state.dots = [];
    }
    renderReviewBoard();
  }

  // Keyboard use of the board: arrows move the focus, Enter picks or moves.
  function handleBoardKey(event) {
    if (!on('page-game-review')) return;
    const cell = event.target && event.target.closest ? event.target.closest('.sq') : null;
    if (!cell || !cell.dataset) return;
    const square = cell.dataset.square;
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      event.stopPropagation();
      handleBoardClick({ target: cell });
      // The board is drawn again, so put the focus back on the same square.
      const boardEl = $('gr-board');
      const next = boardEl && boardEl.querySelector(`.sq[data-square="${square}"]`);
      if (next) next.focus();
      return;
    }
    if (event.key === 'Escape') {
      if (!state.tryInfo) return;
      event.preventDefault();
      event.stopPropagation();
      clearTry();
      renderReviewBoard();
      const boardEl = $('gr-board');
      const next = boardEl && boardEl.querySelector(`.sq[data-square="${square}"]`);
      if (next) next.focus();
      return;
    }
    if (event.key.indexOf('Arrow') === 0) {
      event.preventDefault();
      event.stopPropagation();
      stepBoardFocus(square, event.key);
    }
  }

  // The move number under a point of the graph.
  function graphPlyAt(event) {
    const svg = $('gr-graph');
    if (!svg || !state.analysis) return null;
    const box = svg.getBoundingClientRect();
    if (!box.width) return null;
    const share = clamp((event.clientX - box.left) / box.width, 0, 1);
    return Math.round(share * (state.analysis.engines.length - 1));
  }

  function playTryMove(game, from, to) {
    const legal = game.moves({ square: from, verbose: true }).filter((m) => m.to === to)[0];
    if (!legal || !state.analysis) return;
    const basePly = state.ply;
    const earlier = state.tryInfo;
    const root = state.analysis.engines[basePly];
    // A line of try moves starts at the score of the review position. Each
    // later move is compared with the position it came from, not the old ply.
    const baseCp = earlier && state.tryResult ? state.tryResult.cp : (root ? root.cp : 0);
    const first = !earlier;
    const mv = game.move({ from, to, promotion: legal.promotion ? 'q' : undefined });
    if (!mv) return;
    state.tryFen = game.fen();
    state.tryInfo = {
      san: mv.san,
      uci: mv.from + mv.to + (mv.promotion || ''),
      color: mv.color,
      basePly,
      baseCp,
      first
    };
    state.tryResult = null;
    state.sel = null;
    state.dots = [];
    renderReviewBoard();
    tryNote(`You tried ${mv.san}. Checking the reply…`, true);
    runTrySearch();
  }

  // One quick engine search, so the board can show the answer to your move.
  async function runTrySearch() {
    const info = state.tryInfo;
    if (!info) return;
    state.trying = true;
    try {
      if (!window.createEngine) throw new Error('engine-missing');
      if (!state.engine) {
        const created = await window.createEngine();
        state.engine = created.engine;
      }
      const depth = Math.min(state.depth, 12);
      const res = await state.engine.analyze(state.tryFen, depth, 2500);
      if (!state.tryInfo) return;
      let replySan = '';
      if (res.uci && res.uci.length >= 4) {
        try {
          const reply = new Chess(state.tryFen).move({
            from: res.uci.slice(0, 2),
            to: res.uci.slice(2, 4),
            promotion: res.uci.length > 4 ? res.uci.charAt(4) : undefined
          });
          replySan = (reply && reply.san) || '';
        } catch (e) { replySan = ''; }
      }
      state.tryResult = { bestUci: res.uci || '', replySan, cp: res.cp };
    } catch (e) {
      state.tryResult = null;
      tryNote('The engine could not check that move. Press "Back to the game" and try again.', true);
    } finally {
      state.trying = false;
      renderReviewBoard();
      describeTry();
    }
  }

  function describeTry() {
    const info = state.tryInfo;
    if (!info || !state.analysis) return;
    const move = state.analysis.moves[info.basePly];
    const bestSan = info.first ? ((move && move.bestSan) || '') : '';
    const mover = info.color === 'w' ? 'White' : 'Black';
    // The engine score is from White's side, so flip it for a Black move.
    const share = (cp) => Math.round(info.color === 'w' ? winChance(cp) : 100 - winChance(cp));
    let text = info.first ? `You tried ${info.san}.` : `Then ${info.san}.`;
    if (state.tryResult) {
      text += ` ${mover}'s winning chance: ${share(info.baseCp)}% to ${share(state.tryResult.cp)}%.`;
      if (state.tryResult.replySan) text += ` The engine would answer ${state.tryResult.replySan} (green).`;
    }
    if (bestSan) text += ` The review's best move here was ${bestSan}.`;
    tryNote(text, true);
  }

  function goToPly(ply) {
    if (!state.analysis) return;
    clearTry();
    state.ply = clamp(ply, 0, state.analysis.moves.length);
    renderReview();
  }

  // ------------------------------------------------------- 6. end report
  function pawnWord(cp) {
    if (cp >= MATE_LIMIT) return 'a forced mate';
    const pawns = Math.abs(cp) / 100;
    if (pawns >= 10) return 'more than ten pawns';
    return pawns.toFixed(1) + ' pawns';
  }

  function consequenceText(move) {
    const before = Math.round(move.wpBefore);
    const after = Math.round(move.wpAfter);
    let base;
    if (before >= 70 && after <= 50) base = 'You had a winning position and gave it away.';
    else if (before >= 55 && after < 50) base = 'You had the better game and let the advantage go.';
    else if (after <= 20) base = 'This put you in a lost position.';
    else if (before <= 25 && after > before) base = 'The move was not the problem. The position was already difficult.';
    else base = 'Your position became much worse.';
    const chance = `Your winning chance fell from ${before}% to ${after}%.`;
    if (move.hanging) {
      return `${base} ${chance} You also left a piece worth ${move.hanging} where it could be taken.`;
    }
    return `${base} ${chance}`;
  }

  function buildReport(analysis, side) {
    const sideName = side === 'w' ? 'White' : 'Black';
    const otherName = side === 'w' ? 'Black' : 'White';
    const mine = analysis.moves.filter((m) => m.color === side);
    const counts = analysis.counts[side];
    const phases = analysis.phases[side];

    const worst = mine
      .filter((m) => m.bestUci && m.bestUci !== m.uci)
      .filter((m) => m.cpLoss >= 100 || m.cls === 'blunder' || m.cls === 'mistake')
      .sort((a, b) => b.wpLoss - a.wpLoss || b.cpLoss - a.cpLoss)
      .slice(0, 3)
      .map((move) => ({
        ply: move.ply,
        moveNumber: move.moveNumber,
        played: move.san,
        best: move.bestSan || 'the engine move',
        bestUci: move.bestUci,
        fen: move.fenBefore,
        cpLoss: move.cpLoss,
        wpBefore: move.wpBefore,
        wpAfter: move.wpAfter,
        cls: move.cls,
        consequence: consequenceText(move),
        reason: `You played ${move.san}. The engine wanted ${move.bestSan || 'another move'}. `
          + `Your winning chance fell from ${Math.round(move.wpBefore)}% to ${Math.round(move.wpAfter)}%.`
      }));

    const phaseRows = ['opening', 'middlegame', 'endgame']
      .filter((key) => phases[key].n >= 2)
      .map((key) => ({ key, acc: Math.round(phases[key].avg), n: phases[key].n }));
    const weakPhase = phaseRows.slice().sort((a, b) => a.acc - b.acc)[0] || null;
    const strongPhase = phaseRows.slice().sort((a, b) => b.acc - a.acc)[0] || null;

    const strengths = [];
    const weaknesses = [];
    if (strongPhase && strongPhase.acc >= 80) {
      strengths.push(`Your ${strongPhase.key} was strong: ${strongPhase.acc}% accuracy over ${strongPhase.n} moves.`);
    }
    const bestClasses = mine.filter((m) => m.cls === 'best' || m.cls === 'brilliant' || m.cls === 'great');
    if (bestClasses.length >= 5) {
      strengths.push(`You found the engine's first choice ${times(bestClasses.length)}.`);
    }
    if (!counts.blunders) strengths.push('You had no blunders in this game.');
    if (!strengths.length) {
      strengths.push(analysis.accuracy[side] >= 60
        ? 'Your play stayed steady in this game. Keep going.'
        : 'No strong part stood out here. The moves below show where the points went.');
    }

    if (weakPhase && weakPhase.acc < 80) {
      weaknesses.push(`Your weakest part was the ${weakPhase.key}: ${weakPhase.acc}% accuracy over ${weakPhase.n} moves.`);
    }
    if (counts.blunders) weaknesses.push(`${counts.blunders} ${counts.blunders === 1 ? 'blunder' : 'blunders'} and ${counts.mistakes} ${counts.mistakes === 1 ? 'mistake' : 'mistakes'}.`);
    if (counts.hanging) weaknesses.push(`Hanging pieces: ${times(counts.hanging)} you left a piece where it could be taken.`);
    if (counts.missedMate) weaknesses.push(`Missed mates: ${counts.missedMate}.`);
    if (counts.missedCapture) weaknesses.push(`Missed captures: ${counts.missedCapture}.`);
    if (counts.missedTactic) weaknesses.push(`Missed tactics: ${counts.missedTactic}.`);
    if (counts.timeTrouble) weaknesses.push(`Time trouble hurt you ${times(counts.timeTrouble)}.`);
    if (!weaknesses.length) weaknesses.push('Nothing stood out as a clear weakness. Play a longer game to see more.');

    const tips = buildTips({ analysis, side, sideName, counts, weakPhase, strongPhase, worst });

    const speech = [
      'Review ready, Commander.',
      `${sideName} scored ${Math.round(analysis.accuracy[side])} percent. ${otherName} scored ${Math.round(analysis.accuracy[side === 'w' ? 'b' : 'w'])} percent.`
    ];
    if (worst.length) speech.push(`Your costliest move was ${worst[0].played}. The engine wanted ${worst[0].best}.`);
    if (counts.hanging) speech.push(`You left a piece loose ${times(counts.hanging)}. Check your pieces before you move.`);
    else if (weakPhase) speech.push(`Your weakest part was the ${weakPhase.key}.`);
    if (tips.length) speech.push('I wrote three things to work on below.');

    return {
      side,
      sideName,
      accuracy: Math.round(analysis.accuracy[side]),
      otherAccuracy: Math.round(analysis.accuracy[side === 'w' ? 'b' : 'w']),
      worst,
      strengths,
      weaknesses,
      tips,
      speech: speech.join(' '),
      depth: analysis.depth
    };
  }

  // Exactly three tips, tied to what this game showed.
  function buildTips(ctx) {
    const { counts, weakPhase, strongPhase, worst, analysis, side, sideName } = ctx;
    const tips = [];
    const add = (text) => {
      if (!text) return;
      if (tips.some((t) => t === text)) return;
      if (tips.length < 3) tips.push(text);
    };

    if (counts.hanging >= 1) {
      add(`You left a piece where it could be taken ${times(counts.hanging)}. `
        + 'Before each move, name the enemy pieces you can take and the pieces of yours that are attacked.');
    }
    if (counts.missedMate >= 1) {
      add('You missed a mate. When you see a check, list every check, capture and threat before you pick a move.');
    }
    if (counts.missedCapture >= 1 || counts.missedTactic >= 1) {
      const strong = counts.missedCapture + counts.missedTactic;
      add(`You missed ${strong} strong ${strong === 1 ? 'capture or check' : 'captures or checks'}. `
        + 'Scan captures and checks for both sides on every move.');
    }
    if (counts.timeTrouble >= 1) {
      add(`You used a lot of time: ${times(counts.timeTrouble)} you moved with under 20 seconds left and lost ground. `
        + 'Spend less time on quiet opening moves, so you have time for the hard ones.');
    }
    if (weakPhase && weakPhase.acc < 80) {
      const strongPart = strongPhase && strongPhase.key !== weakPhase.key
        ? ` You scored ${strongPhase.acc}% in the ${strongPhase.key}.`
        : '';
      add(`Your ${weakPhase.key} was the weak part: ${weakPhase.acc}% accuracy over ${weakPhase.n} moves.${strongPart} `
        + `Slow down on the first few moves of the ${weakPhase.key}.`);
    }
    if (worst.length) {
      const first = worst[0];
      add(`Your costliest move was ${first.played}. Stop before a capture or a check and ask what your opponent can answer.`);
    }
    if (analysis.accuracy[side] < 70) {
      add(`Your accuracy was ${Math.round(analysis.accuracy[side])}%. Take one short pause on every move, even the easy ones.`);
    }

    const fallbacks = [
      'Check the position of your king and every enemy check before you move.',
      'Play a longer game at a slower time control, so you can use the ideas from this review.',
      'After each game, look at your three worst moves and write one lesson for each.'
    ];
    fallbacks.forEach((text) => { if (tips.length < 3) add(text); });

    return tips.slice(0, 3);
  }

  function renderReport() {
    const report = state.report;
    if (!report) return;

    // The three biggest blunders.
    const holder = $('gr-blunders');
    if (holder) {
      holder.innerHTML = '';
      if (!report.worst.length) {
        const p = document.createElement('p');
        p.className = 'gr-note';
        p.textContent = 'I found no clear blunder for this side. Try the other side, or a longer game.';
        holder.appendChild(p);
      }
      report.worst.forEach((item, index) => {
        const box = document.createElement('div');
        box.className = 'gr-blunder';

        const head = document.createElement('div');
        head.className = 'gr-blunder-head';
        const tag = document.createElement('span');
        tag.className = 'gr-tag';
        tag.textContent = `Blunder ${index + 1}`;
        const title = document.createElement('b');
        title.textContent = `Move ${item.moveNumber}: ${item.played}`;
        head.append(tag, title);
        box.appendChild(head);

        const kv = document.createElement('div');
        kv.className = 'gr-kv';
        const rows = [
          ['You played', item.played],
          ['Best move', item.best],
          ['Loss', item.cpLoss >= 1000 ? 'more than ten pawns' : pawnWord(item.cpLoss)]
        ];
        rows.forEach(([key, value]) => {
          const k = document.createElement('span');
          k.textContent = key;
          const v = document.createElement('b');
          v.textContent = value;
          kv.append(k, v);
        });
        box.appendChild(kv);

        const consequence = document.createElement('p');
        consequence.className = 'gr-note';
        consequence.textContent = item.consequence;
        box.appendChild(consequence);

        const tryBtn = document.createElement('button');
        tryBtn.type = 'button';
        tryBtn.className = 'icon-btn gr-try';
        tryBtn.textContent = 'Try it';
        tryBtn.onclick = () => tryBlunder(item);
        box.appendChild(tryBtn);

        holder.appendChild(box);
      });
    }

    // Strengths and weaknesses.
    const findings = $('gr-findings');
    if (findings) {
      findings.innerHTML = '';
      const made = (title, lines) => {
        const block = document.createElement('div');
        block.className = 'gr-block';
        const h = document.createElement('h4');
        h.textContent = title;
        const ul = document.createElement('ul');
        lines.forEach((line) => {
          const li = document.createElement('li');
          li.textContent = line;
          ul.appendChild(li);
        });
        block.append(h, ul);
        return block;
      };
      findings.append(made('Strengths', report.strengths), made('Weaknesses', report.weaknesses));
    }

    // Exactly three tips.
    const tips = $('gr-tips');
    if (tips) {
      tips.innerHTML = '';
      report.tips.slice(0, 3).forEach((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        tips.appendChild(li);
      });
    }

    const meta = $('gr-report-meta');
    if (meta) {
      meta.innerHTML = '';
      const add = (key, value) => {
        const span = document.createElement('span');
        span.innerHTML = `${key} <b>${value}</b>`;
        meta.appendChild(span);
      };
      add('White', report.side === 'w' ? report.accuracy + '%' : report.otherAccuracy + '%');
      add('Black', report.side === 'b' ? report.accuracy + '%' : report.otherAccuracy + '%');
      add('Depth', String(report.depth));
    }

    if (!state.spoke && typeof window.mentorSpeak === 'function') {
      state.spoke = true;
      window.mentorSpeak(report.speech);
    }
  }

  // Turn one blunder into a puzzle on the practice board.
  function tryBlunder(item) {
    if (!item || !item.fen || !item.bestUci) return;
    // The practice board has its own engine, so let this one go.
    clearTry();
    stopEngine();
    if (typeof window.openFeature === 'function') window.openFeature('mistakes');
    if (typeof window.showMistakes === 'function') {
      window.showMistakes([{
        id: 'game-review-' + item.ply,
        move: item.moveNumber,
        played: item.played,
        best: item.best,
        bestUci: item.bestUci,
        cpLoss: item.cpLoss,
        fen: item.fen,
        reason: item.reason
      }]);
    }
  }

  // ------------------------------------------------------- 7. saved reviews
  function hashPgn(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193 ^ clean.length;
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ code, 2654435761) >>> 0;
    }
    return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
  }

  async function currentUserId() {
    const db = window.kwDb;
    if (!db) return '';
    try {
      const result = await db.auth.getUser();
      const user = result && result.data && result.data.user;
      return user ? user.id : '';
    } catch (e) { return ''; }
  }

  async function loadSavedReview(hash) {
    const db = window.kwDb;
    if (!db) return null;
    const userId = await currentUserId();
    if (!userId) return null;
    try {
      const result = await db.from('analyzed_games')
        .select('analysis')
        .eq('user_id', userId)
        .eq('pgn_hash', hash)
        .maybeSingle();
      if (result.error) {
        if (result.error.code === '42P01') console.warn('analyzed_games is missing. Run supabase/analyzed_games.sql.');
        return null;
      }
      return (result.data && result.data.analysis) || null;
    } catch (e) { return null; }
  }

  async function saveReviewToCloud(analysis) {
    const db = window.kwDb;
    if (!db) return;
    const userId = await currentUserId();
    if (!userId) return;
    try {
      const result = await db.from('analyzed_games').upsert({
        user_id: userId,
        pgn_hash: analysis.pgnHash,
        analysis
      }, { onConflict: 'user_id,pgn_hash' });
      if (result.error) {
        if (result.error.code === '42P01') {
          console.warn('analyzed_games is missing. Run supabase/analyzed_games.sql.');
          saveNote('This review was not saved: the saved-reviews table is missing in the database.');
        } else {
          console.warn('The review was not saved:', result.error.message);
          saveNote('This review was not saved to your account. You can still read and use it here.');
        }
      } else {
        saveNote('');
      }
    } catch (e) {
      // A failed save must not spoil the review, but say that it failed.
      saveNote('This review was not saved to your account. You can still read and use it here.');
    }
  }

  // ------------------------------------------------------------ 8. buttons
  function setSide(side) {
    state.side = side === 'b' ? 'b' : 'w';
    const w = $('gr-side-w');
    const b = $('gr-side-b');
    if (w) { w.classList.toggle('on', state.side === 'w'); w.setAttribute('aria-pressed', String(state.side === 'w')); }
    if (b) { b.classList.toggle('on', state.side === 'b'); b.setAttribute('aria-pressed', String(state.side === 'b')); }
    if (state.analysis) {
      state.report = buildReport(state.analysis, state.side);
      state.spoke = false;
      renderReview();
      renderReport();
    }
  }

  function setDepth(depth) {
    state.depth = depth === 12 ? 12 : 10;
    const fast = $('gr-depth-10');
    const deep = $('gr-depth-12');
    if (fast) { fast.classList.toggle('on', state.depth === 10); fast.setAttribute('aria-pressed', String(state.depth === 10)); }
    if (deep) { deep.classList.toggle('on', state.depth === 12); deep.setAttribute('aria-pressed', String(state.depth === 12)); }
  }

  async function startReview() {
    if (state.running) return;
    errorText('');
    saveNote('');
    const textarea = $('gr-pgn');
    const pgn = ((textarea && textarea.value) || '').trim();
    if (!pgn) {
      errorText('Paste a PGN first. Copy it from the game page and paste it above.');
      return;
    }

    const parsed = parsePgn(pgn);
    if (!parsed.ok) { errorText(parsed.error); return; }
    if (parsed.moves.length < 2) {
      errorText('This game has fewer than two moves. Paste a full game.');
      return;
    }

    state.pgn = pgn;
    state.spoke = false;
    state.analysis = null;
    state.report = null;

    if (parsed.moves.length > MAX_PLIES) {
      errorText(`This game is long. I will check the first ${MAX_PLIES} moves only.`);
    }

    const hash = hashPgn(pgn);
    const saved = await loadSavedReview(hash);
    if (saved && saved.moves && saved.moves.length) {
      state.analysis = saved;
      state.ply = saved.moves.length;
      state.report = buildReport(saved, state.side);
      state.spoke = false;
      show($('gr-review'), true);
      show($('gr-report'), true);
      show($('gr-progress-card'), false);
      renderReview();
      renderReport();
      note(`Saved review loaded at once (depth ${saved.depth}).`);
      return;
    }

    const trimmed = parsed.moves.length > MAX_PLIES
      ? { ...parsed, moves: parsed.moves.slice(0, MAX_PLIES) }
      : parsed;
    await runAnalysis(trimmed);
  }

  function cancelReview() {
    if (!state.running) return;
    state.cancelled = true;
    if (state.engine) { try { state.engine.send('stop'); } catch (e) {} }
    const text = $('gr-progress-text');
    if (text) text.textContent = 'Stopping…';
  }

  // The user's own chess.com games. The site already has a small list helper
  // (requestGameList), so use it first; if it cannot help, try chess.com directly.
  async function loadChessComGames() {
    const nameField = $('gr-chess-name');
    const saved = (nameField && nameField.value.trim()) || '';
    const name = saved || (typeof window.savedChessUsername === 'function' ? window.savedChessUsername() : '');
    if (!name) {
      errorText('Type your chess.com name first.');
      return;
    }
    errorText('');
    note('Looking for your games on chess.com…', true);

    if (typeof window.requestGameList === 'function') {
      try {
        const games = await window.requestGameList(name);
        const withPgn = (games || []).filter((g) => g && typeof g.pgn === 'string' && g.pgn.trim());
        if (withPgn.length) {
          note('Pick a game below. I will load the moves into the box.', true);
          renderChessComList(withPgn.slice(0, 8), name);
          return;
        }
      } catch (err) {
        if (err && err.code === 'username-not-found') {
          note(`I could not find ${name} on chess.com. Check the spelling.`, true);
          return;
        }
        if (err && err.code === 'no-games') {
          note(`${name} has no finished games on chess.com yet.`, true);
          return;
        }
      }
    }

    try {
      const archiveRes = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(name)}/games/archives`);
      if (archiveRes.status === 404) {
        note('I could not find that name on chess.com. Check the spelling.', true);
        return;
      }
      if (!archiveRes.ok) throw new Error('archive');
      const archiveData = await archiveRes.json();
      const archives = Array.isArray(archiveData.archives) ? archiveData.archives : [];
      if (!archives.length) {
        note(`${name} has no finished games on chess.com yet.`, true);
        return;
      }

      let games = [];
      for (let i = archives.length - 1; i >= 0 && i >= archives.length - 3 && games.length < 8; i--) {
        const monthRes = await fetch(archives[i]);
        if (!monthRes.ok) continue;
        const month = await monthRes.json();
        const rows = (Array.isArray(month.games) ? month.games : []).filter((g) => g && g.pgn);
        for (let j = rows.length - 1; j >= 0 && games.length < 8; j--) games.push(rows[j]);
      }

      if (!games.length) {
        note('I found no games with moves in your last three months.', true);
        return;
      }
      note('Pick a game below. I will load the moves into the box.', true);
      renderChessComList(games, name);
    } catch (e) {
      note('I could not load your games. Copy the PGN from the chess.com game page and paste it above.', true);
    }
  }

  // Two shapes arrive here: the site's own game list, and the raw chess.com game.
  function gameRowInfo(game, name) {
    if (game.color) {
      return {
        mine: game.color === 'white' ? 'w' : 'b',
        opponent: game.opponent || 'your opponent',
        date: game.endTime ? new Date(game.endTime * 1000).toLocaleDateString() : ''
      };
    }
    const white = (game.white && game.white.username) || 'White';
    const black = (game.black && game.black.username) || 'Black';
    const mine = white.toLowerCase() === String(name || '').toLowerCase() ? 'w' : 'b';
    return {
      mine,
      opponent: mine === 'w' ? black : white,
      date: game.end_time ? new Date(game.end_time * 1000).toLocaleDateString() : ''
    };
  }

  function renderChessComList(games, name) {
    const holder = $('gr-game-list');
    if (!holder) return;
    holder.innerHTML = '';
    holder.hidden = false;
    games.forEach((game) => {
      const info = gameRowInfo(game, name);
      const mine = info.mine;
      const opponent = info.opponent;
      const date = info.date;

      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'gr-move';
      const main = document.createElement('span');
      main.className = 'san';
      main.textContent = `vs ${opponent} · you played ${mine === 'w' ? 'White' : 'Black'}` + (date ? ` · ${date}` : '');
      row.appendChild(main);
      row.onclick = () => {
        const textarea = $('gr-pgn');
        if (textarea) {
          textarea.value = game.pgn;
          textarea.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        setSide(mine);
        note(`Loaded the game against ${opponent}. Press Review this game.`, true);
      };
      holder.appendChild(row);
    });
  }

  function openGameReview() {
    if (typeof window.showPage !== 'function') return;
    window.showPage('page-game-review');
    const nameField = $('gr-chess-name');
    if (nameField && !nameField.value && typeof window.savedChessUsername === 'function') {
      nameField.value = window.savedChessUsername();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // The mentor page has its own paste box. Copy it across and start the check.
  function startMentorReview() {
    const box = $('gr-mentor-pgn');
    const inline = $('gr-mentor-error');
    const pgn = ((box && box.value) || '').trim();
    if (inline) { inline.textContent = ''; inline.hidden = true; }
    if (!pgn) {
      if (inline) { inline.textContent = 'Paste a PGN first. Copy it from the game page and paste it above.'; inline.hidden = false; }
      if (box) box.focus();
      return;
    }
    const target = $('gr-pgn');
    if (target) target.value = pgn;
    openGameReview();
    startReview();
  }

  function closeGameReview() {
    if (state.running) cancelReview();
    stopEngine();
    if (typeof window.showPage === 'function') window.showPage('page-dashboard');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ----------------------------------------------------------- start-up
  document.addEventListener('keydown', (event) => {
    if (!on('page-game-review')) return;
    if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    if (event.key === 'ArrowLeft') { goToPly(state.ply - 1); event.preventDefault(); }
    if (event.key === 'ArrowRight') { goToPly(state.ply + 1); event.preventDefault(); }
  });

  window.openGameReview = openGameReview;
  window.startMentorReview = startMentorReview;
  window.closeGameReview = closeGameReview;
  window.grStart = startReview;
  window.grCancel = cancelReview;
  window.grSetSide = setSide;
  window.grSetDepth = setDepth;
  window.grPrev = () => goToPly(state.ply - 1);
  window.grNext = () => goToPly(state.ply + 1);
  window.grResetTry = () => {
    clearTry();
    renderReviewBoard();
  };
  const reviewBoardEl = $('gr-board');
  if (reviewBoardEl) {
    reviewBoardEl.addEventListener('click', handleBoardClick);
    reviewBoardEl.addEventListener('keydown', handleBoardKey);
  }
  const graphEl = $('gr-graph');
  if (graphEl) {
    graphEl.addEventListener('click', (event) => {
      const ply = graphPlyAt(event);
      if (ply !== null) goToPly(ply);
    });
  }
  window.grLoadChessCom = loadChessComGames;
  window.grToggleArrows = () => {
    state.arrows = !state.arrows;
    const btn = $('gr-arrow-toggle');
    if (btn) {
      btn.textContent = state.arrows ? 'Arrows: on' : 'Arrows: off';
      btn.setAttribute('aria-pressed', String(state.arrows));
    }
    renderReviewBoard();
  };
})();
