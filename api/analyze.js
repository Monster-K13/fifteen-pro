const { Chess } = require('chess.js');
const initStockfish = require('stockfish');

// The Stockfish wasm build sets globalThis.fetch to null. Keep a private copy,
// so later requests in the same warm instance can still reach chess.com.
const httpFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;

const USER_AGENT = 'KnightsWatch-App/1.0 (contact@knightswatch.com)';
const CHESS_API = 'https://api.chess.com/pub';

// Analysis limits. They keep the function inside the Vercel time limit.
const ENGINE_DEPTH = 8;
const MAX_MISTAKES = 3;
const MAX_POSITIONS = 40;            // how many of the player's own moves we check
const MOVE_TIMEOUT_MS = 4000;        // one engine search must not run longer
const TOTAL_BUDGET_MS = 25000;       // the whole analysis must not run longer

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

  const state = { engine: null, onBestmove: null };
  state.engine = initStockfish((line) => {
    const text = String(line).trim();
    if (!text.startsWith('bestmove')) return;
    if (state.onBestmove) {
      const callback = state.onBestmove;
      state.onBestmove = null;
      callback(text);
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

// Ask for the best move of one position. Resolves to UCI text like "g1f3".
function bestMove(state, fen, timeoutMs) {
  return new Promise((resolve) => {
    let finished = false;

    const finish = (uci) => {
      if (finished) return;
      finished = true;
      state.onBestmove = null;
      clearTimeout(timer);
      resolve(uci);
    };

    state.onBestmove = (line) => {
      const uci = line.split(/\s+/)[1];
      finish(!uci || uci === '(none)' ? null : uci);
    };

    const timer = setTimeout(() => {
      try { state.engine.processCommand('stop'); } catch (e) { /* engine is gone */ }
      // Wait for the engine to stop, so its late answer cannot land on the next position.
      state.onBestmove = () => finish(null);
      setTimeout(() => finish(null), 2000);
    }, timeoutMs);

    state.engine.processCommand(`position fen ${fen}`);
    state.engine.processCommand(`go depth ${ENGINE_DEPTH}`);
  });
}

// Run the engine over the player's moves, one request at a time.
function findMistakes(playerMoves, deadline) {
  const run = engineQueue.then(async () => {
    const state = engineInstance();
    const blunders = [];
    let checked = 0;
    let engineFailed = false;

    for (const move of playerMoves) {
      if (blunders.length >= MAX_MISTAKES) break;
      if (checked >= MAX_POSITIONS) break;
      if (Date.now() > deadline) break;

      const best = await bestMove(state, move.fen, MOVE_TIMEOUT_MS);
      checked++;

      if (!best) { engineFailed = true; break; }
      if (best === move.uci) continue;  // the player found the engine move

      const bestSan = uciToSan(move.fen, best);
              blunders.push({
          move: move.moveNumber,
          played: move.san,
          best: bestSan,
          fen: move.fen,
          bestUci: best,
          reason: `The engine preferred ${bestSan} to maintain the advantage.`
        });
    }

    return { blunders, checked, engineFailed };
  });

  // A failed run must not block the queue.
  engineQueue = run.then(() => undefined, () => undefined);
  return run;
}

// Turn a UCI move ("g1f3") into normal chess text ("Nf3").
function uciToSan(fen, uci) {
  try {
    const board = new Chess(fen);
    const move = board.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4, 5) || undefined
    });
    return move ? move.san : uci;
  } catch (e) {
    return uci;
  }
}

// List the player's own moves with the position in front of each move.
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

module.exports = async function handler(req, res) {
  // Allow CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { platform, username } = body;
  const cleanName = typeof username === 'string' ? username.trim() : '';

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
        return res.status(404).json({ error: 'Chess.com username not found', username: cleanName });
      }
      throw error;
    }

    if (!Array.isArray(archives) || archives.length === 0) {
      return res.status(404).json({ error: 'This player has no games on chess.com yet', username: cleanName });
    }

    // 2. Walk back from the newest archive until a month with games is found.
    let latestGame = null;
    for (let i = archives.length - 1; i >= 0 && !latestGame; i--) {
      const month = await getJson(archives[i]);
      const games = Array.isArray(month.games) ? month.games : [];
      if (games.length > 0) latestGame = games[games.length - 1];
    }

    if (!latestGame) {
      return res.status(404).json({ error: 'No games found for this player', username: cleanName });
    }

    // 3. Learn which side the player had, and read the opponent and the result.
    const whiteName = (latestGame.white && latestGame.white.username) || '';
    const blackName = (latestGame.black && latestGame.black.username) || '';
    const isWhite = whiteName.toLowerCase() === cleanName.toLowerCase();
    const me = isWhite ? latestGame.white : latestGame.black;
    const opponent = isWhite ? latestGame.black : latestGame.white;

    if (!me || !opponent) throw new Error('The latest game has no player names');

    const rawResult = me.result || 'unknown';
    const result = DRAW_RESULTS.includes(rawResult) ? 'draw' : rawResult;

    // 4. Run Stockfish over the player's own moves.
    const playerMoves = collectPlayerMoves(latestGame.pgn || '', isWhite ? 'w' : 'b');
    let blunders = [];
    let checked = 0;
    let engineFailed = false;

    if (playerMoves.length > 0) {
      const scan = await findMistakes(playerMoves, deadline);
      blunders = scan.blunders;
      checked = scan.checked;
      engineFailed = scan.engineFailed;
    }

    // 5. Simple accuracy from the number of mistakes.
    //    It is a rough number until the engine gives real centipawns.
    const accuracy = Math.max(20, 100 - 5 * blunders.length);

    const analysis = {
      accuracy,
      movesChecked: checked,
      movesTotal: playerMoves.length,
      partial: checked < playerMoves.length,
      engineFailed,
      gameUrl: latestGame.url || '',
      opponent: opponent.username || 'your opponent',
      opponentRating: opponent.rating || null,
      color: isWhite ? 'white' : 'black',
      result,
      rawResult,
      endTime: latestGame.end_time || null,
      timeClass: latestGame.time_class || '',
      pgn: latestGame.pgn || '',
      blunders
    };

    return res.status(200).json({ status: 'analyzed', username: cleanName, analysis });
  } catch (error) {
    console.error('Backend Error:', error);
    const status = error.status >= 500 ? 502 : 500;
    return res.status(status).json({ error: 'Failed to fetch game', details: error.message });
  }
};
