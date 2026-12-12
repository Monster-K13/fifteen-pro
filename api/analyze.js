const { Chess } = require('chess.js');
const initStockfish = require('stockfish');

// The Stockfish wasm build sets globalThis.fetch to null. Keep a private copy,
// so later requests in the same warm instance can still reach chess.com.
const httpFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;

const USER_AGENT = 'KnightsWatch-App/1.0 (contact@knightswatch.com)';
const CHESS_API = 'https://api.chess.com/pub';

// Analysis limits. They keep the function inside the Vercel time limit.
const ENGINE_DEPTH = 8;
const MAX_MISTAKES = 8;              // report this many mistakes at most
const MAX_POSITIONS = 60;            // how many of the player's own moves we check
const BLUNDER_CP = 100;              // only a drop of one pawn or more counts
const MOVE_TIMEOUT_MS = 4000;        // one engine search must not run longer
const TOTAL_BUDGET_MS = 40000;       // the whole analysis must not run longer
const RECENT_GAMES = 12;             // pick at random from these recent games

const MATE_SCORE = 10000;

// Chess.com result words that mean the game was a draw.
const DRAW_RESULTS = ['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'];

async function getJson(url) {
  if (!httpFetch) throw new Error('No fetch implementation is available');
  const response = await httpFetch(url, { headers: { 'User-Agent': USER_AGENT } });

  if (!response.ok) {
    const error = new Error(`Chess.com answered ${response.status} for ${url}`);
    error.status = response.status;
    throw error;
  }

  return response.json();
}

// The wasm build can only be started once per Node process, so one engine is kept
// warm and shared. Requests take turns through engineQueue.
let engineState = null;
let engineQueue = Promise.resolve();

function engineInstance() {
  if (engineState) return engineState;

  const state = { engine: null, onBestmove: null, lastInfo: '' };
  state.engine = initStockfish((line) => {
    const text = String(line).trim();
    if (text.startsWith('info')) { state.lastInfo = text; return; }
    if (!text.startsWith('bestmove')) return;
    if (state.onBestmove) {
      const callback = state.onBestmove;
      state.onBestmove = null;
      callback(text, state.lastInfo);
    }
  });

  // Starting the engine clears the global fetch, so put it back.
  globalThis.fetch = httpFetch;

  state.engine.processCommand('uci');
  state.engine.processCommand('setoption name Threads value 1');
  state.engine.processCommand('setoption name Hash value 16');
  state.engine.processCommand('isready');

  engineState = state;
  return state;
}

// Read the score of one search. The number is from the side to move, in centipawns.
function scoreFromInfo(info) {
  const match = /score (cp|mate) (-?\d+)/.exec(info || '');
  if (!match) return null;

  const value = Number(match[2]);
  if (match[1] !== 'mate') return value;

  // Mate in n for the side to move is a huge score, mate against it a huge loss.
  return value > 0 ? MATE_SCORE - value * 10 : -MATE_SCORE - value * 10;
}

function pvFromInfo(info) {
  const match = / pv (.+)$/.exec(info || '');
  return match ? match[1].trim().split(/\s+/) : [];
}

// Turn a UCI line into normal chess text, like "e4 d5 exd5".
function pvToSan(fen, pv, limit) {
  const board = new Chess(fen);
  const out = [];

  for (const uci of pv.slice(0, limit)) {
    try {
      const move = board.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.slice(4, 5) || undefined
      });
      if (!move) break;
      out.push(move.san);
    } catch (e) {
      break;
    }
  }

  return out;
}

// Turn a UCI move ("g1f3") into normal chess text ("Nf3").
function uciToSan(fen, uci) {
  const san = pvToSan(fen, [uci], 1);
  return san.length ? san[0] : uci;
}

// Ask the engine for one search. Resolves to { uci, score, pv }.
function search(state, fen, timeoutMs, onlyMove) {
  return new Promise((resolve) => {
    let finished = false;

    const finish = (result) => {
      if (finished) return;
      finished = true;
      state.onBestmove = null;
      clearTimeout(timer);
      resolve(result);
    };

    state.onBestmove = (line, info) => {
      const uci = line.split(/\s+/)[1];
      if (!uci || uci === '(none)') { finish(null); return; }
      finish({ uci, score: scoreFromInfo(info), pv: pvFromInfo(info) });
    };

    const timer = setTimeout(() => {
      try { state.engine.processCommand('stop'); } catch (e) { /* engine is gone */ }
      // Wait for the engine to stop, so its late answer cannot land on the next position.
      state.onBestmove = () => finish(null);
      setTimeout(() => finish(null), 2000);
    }, timeoutMs);

    state.engine.processCommand(`position fen ${fen}`);
    state.engine.processCommand(onlyMove
      ? `go depth ${ENGINE_DEPTH} searchmoves ${onlyMove}`
      : `go depth ${ENGINE_DEPTH}`);
  });
}

// A score in pawns, like "+1.2" or "-0.8".
function pawnText(cp) {
  if (cp === null || cp === undefined) return 'an even game';
  if (Math.abs(cp) >= MATE_SCORE - 1000) {
    return cp > 0 ? 'a forced mate' : 'a lost game';
  }
  const pawns = cp / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

// Read the player's own moves, with the position before each one.
function collectPlayerMoves(pgn, color) {
  const parsed = new Chess();
  if (!parsed.load_pgn(pgn)) return [];

  const sanList = parsed.history();
  const board = new Chess();
  const list = [];

  for (let i = 0; i < sanList.length; i++) {
    const fenBefore = board.fen();
    const turn = board.turn();
    let move = null;
    try { move = board.move(sanList[i]); } catch (e) { break; }
    if (!move) break;

    if (turn === color) {
      list.push({
        moveNumber: Math.floor(i / 2) + 1,
        san: move.san,
        uci: move.from + move.to + (move.promotion || ''),
        fen: fenBefore
      });
    }
  }

  return list;
}

// Score every player move, then keep the ones that lose real material.
async function findMistakes(playerMoves, deadline) {
  const run = engineQueue.then(async () => {
    const state = engineInstance();
    const mistakes = [];
    let checked = 0;
    let engineFailed = false;

    for (const move of playerMoves) {
      if (mistakes.length >= MAX_MISTAKES) break;
      if (checked >= MAX_POSITIONS) break;
      if (Date.now() > deadline) break;

      // 1. The engine's own move and its score for this side.
      const best = await search(state, move.fen, MOVE_TIMEOUT_MS);
      if (!best) { engineFailed = true; break; }

      // 2. The player's move was already the engine choice: nothing to say.
      if (best.uci === move.uci) { checked++; continue; }

      // 3. Score the move the player really played.
      const played = await search(state, move.fen, MOVE_TIMEOUT_MS, move.uci);
      checked++;
      if (!played) { engineFailed = true; break; }

      const bestScore = best.score === null ? 0 : best.score;
      const playedScore = played.score === null ? 0 : played.score;
      const loss = bestScore - playedScore;
      if (loss < BLUNDER_CP) continue;   // a small difference is not a mistake

      const bestSan = uciToSan(move.fen, best.uci);
      const line = pvToSan(move.fen, best.pv, 3);
      const lostPawns = (loss / 100).toFixed(1);

      // The engine line shows the plan behind the better move.
      const plan = line.slice(1);
      const planText = line.length ? ` The line is ${line.join(' ')}.` : '';

      mistakes.push({
        move: move.moveNumber,
        played: move.san,
        best: bestSan,
        fen: move.fen,
        bestUci: best.uci,
        evalBest: bestScore,
        evalPlayed: playedScore,
        cpLoss: loss,
        line,
        plan: plan.join(' '),
        reason: `Your move ${move.san} loses about ${lostPawns} pawns. The engine wanted ${bestSan}.${planText} It keeps ${pawnText(bestScore)} for you.`
      });
    }

    return { mistakes, checked, engineFailed };
  });

  // A failed run must not block the queue.
  engineQueue = run.then(() => undefined, () => undefined);
  return run;
}

// Collect the newest games of the player, newest first.
async function collectRecentGames(archives) {
  const pool = [];

  for (let i = archives.length - 1; i >= 0 && pool.length < RECENT_GAMES; i--) {
    const month = await getJson(archives[i]);
    const games = Array.isArray(month.games) ? month.games : [];
    for (let j = games.length - 1; j >= 0 && pool.length < RECENT_GAMES; j--) {
      pool.push(games[j]);
    }
  }

  return pool;
}

// One small line per recent game, for the player to choose from.
function summarizeGame(game, name) {
  const whiteName = (game.white && game.white.username) || '';
  const isWhite = whiteName.toLowerCase() === name.toLowerCase();
  const me = isWhite ? game.white : game.black;
  const opponent = isWhite ? game.black : game.white;
  const raw = (me && me.result) || 'unknown';

  return {
    url: game.url || '',
    opponent: (opponent && opponent.username) || 'your opponent',
    opponentRating: (opponent && opponent.rating) || null,
    myRating: (me && me.rating) || null,
    color: isWhite ? 'white' : 'black',
    result: DRAW_RESULTS.includes(raw) ? 'draw' : raw,
    rawResult: raw,
    endTime: game.end_time || null,
    timeClass: game.time_class || '',
    // The game text, so the browser can review the moves on its own engine.
    pgn: game.pgn || ''
  };
}

// Read the number from a chess.com game link, like https://www.chess.com/game/live/123456.
function gameIdFromUrl(url) {
  const match = /^https?:\/\/(?:www\.)?chess\.com\/game\/(?:live|daily)\/(\d+)/i.exec(String(url || ''));
  return match ? match[1] : '';
}

// Analyze one chosen game and return the report the page shows.
async function analyzeOneGame(game, cleanName, deadline) {
  const whiteName = (game.white && game.white.username) || '';
  const isWhite = whiteName.toLowerCase() === cleanName.toLowerCase();
  const me = isWhite ? game.white : game.black;
  const opponent = isWhite ? game.black : game.white;

  if (!me || !opponent) throw new Error('The chosen game has no player names');

  const opponentName = (opponent.username || '').toLowerCase();
  const myName = (me.username || '').toLowerCase();
  if (opponentName !== cleanName.toLowerCase() && myName !== cleanName.toLowerCase()) {
    const error = new Error('That game is not yours');
    error.code = 'not-your-game';
    throw error;
  }

  const rawResult = me.result || 'unknown';
  const result = DRAW_RESULTS.includes(rawResult) ? 'draw' : rawResult;

  // Run Stockfish over the player's own moves.
  const playerMoves = collectPlayerMoves(game.pgn || '', isWhite ? 'w' : 'b');
  let mistakes = [];
  let checked = 0;
  let engineFailed = false;

  if (playerMoves.length > 0) {
    const scan = await findMistakes(playerMoves, deadline);
    mistakes = scan.mistakes;
    checked = scan.checked;
    engineFailed = scan.engineFailed;
  }

  // Rough accuracy from the size of the mistakes found.
  const totalLoss = mistakes.reduce((sum, item) => sum + item.cpLoss, 0);
  const accuracy = Math.max(10, Math.min(100, Math.round(100 - totalLoss / 60)));

  return {
    accuracy,
    movesChecked: checked,
    movesTotal: playerMoves.length,
    partial: checked < playerMoves.length,
    engineFailed,
    gameUrl: game.url || '',
    opponent: opponent.username || 'your opponent',
    opponentRating: opponent.rating || null,
    color: isWhite ? 'white' : 'black',
    result,
    rawResult,
    endTime: game.end_time || null,
    timeClass: game.time_class || '',
    blunders: mistakes
  };
}

module.exports = async function handler(req, res) {
  // Allow CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { platform, username, exclude } = body;
  const cleanName = typeof username === 'string' ? username.trim() : '';
  const skipUrl = typeof exclude === 'string' ? exclude : '';
  const action = String(body.action || 'analyze').toLowerCase();
  const requestedGame = typeof body.gameUrl === 'string' ? body.gameUrl : '';

  if (!cleanName) {
    return res.status(400).json({ error: 'Username is required' });
  }

  if (platform && platform.toLowerCase() !== 'chess.com') {
    return res.status(400).json({ error: 'Only the chess.com platform is supported right now' });
  }

  const deadline = Date.now() + TOTAL_BUDGET_MS;

  try {
    // 1. Find the monthly archives of this player.
    let archives;
    try {
      const archiveData = await getJson(`${CHESS_API}/player/${encodeURIComponent(cleanName)}/games/archives`);
      archives = archiveData.archives;
    } catch (error) {
      if (error.status === 404) {
        return res.status(404).json({ error: 'Chess.com username not found', code: 'username-not-found', username: cleanName });
      }
      throw error;
    }

    if (!Array.isArray(archives) || archives.length === 0) {
      return res.status(404).json({ error: 'This player has no games on chess.com yet', code: 'no-games', username: cleanName });
    }

    // 2. The recent games. The page uses them for the picker.
    const pool = await collectRecentGames(archives);
    if (pool.length === 0) {
      return res.status(404).json({ error: 'No games found for this player', code: 'no-games', username: cleanName });
    }

    if (action === 'list') {
      return res.status(200).json({
        status: 'ok',
        username: cleanName,
        games: pool.map((game) => summarizeGame(game, cleanName))
      });
    }

    // 3. Read the game the player picked. Without a pick, take a random recent game
    //    and skip the last one we showed, so an old button still gives a new game.
    let chosenGame = null;
    if (requestedGame) {
      const gameId = gameIdFromUrl(requestedGame);
      if (!gameId) {
        return res.status(400).json({ error: 'That is not a chess.com game link', code: 'bad-game-url' });
      }
      // The game is already in the recent list, with its PGN.
      chosenGame = pool.find((game) => game.url === requestedGame) || null;
      if (!chosenGame) {
        return res.status(404).json({
          error: 'That game is not in your recent list. Pick another one.',
          code: 'game-not-found',
          username: cleanName
        });
      }
    } else {
      const fresh = pool.filter((game) => game.url !== skipUrl);
      const choices = fresh.length > 0 ? fresh : pool;
      chosenGame = choices[Math.floor(Math.random() * choices.length)];
    }

    // 4. Run Stockfish over the chosen game and send the report.
    const analysis = await analyzeOneGame(chosenGame, cleanName, deadline);
    return res.status(200).json({ status: 'analyzed', username: cleanName, analysis });
  } catch (error) {
    console.error('Backend Error:', error);
    if (error.code === 'not-your-game') {
      return res.status(403).json({ error: 'That game is not yours', code: error.code });
    }
    const status = error.status >= 500 ? 502 : 500;
    return res.status(status).json({ error: 'Failed to fetch game', details: error.message });
  }
};
