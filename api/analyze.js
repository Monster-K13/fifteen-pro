const { Chess } = require('chess.js');
const initStockfish = require('stockfish');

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
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });

  if (!response.ok) {
    const error = new Error(`Chess.com answered ${response.status} for ${url}`);
    error.status = response.status;
    throw error;
  }

  return response.json();
}

// One Stockfish process per request. It talks in the UCI protocol.
function openEngine() {
  let listener = null;
  let dead = false;

  const engine = initStockfish((line) => {
    if (listener) listener(String(line).trim());
  });

  engine.processCommand('uci');
  engine.processCommand('setoption name Threads value 1');
  engine.processCommand('setoption name Hash value 16');
  engine.processCommand('isready');

  return {
    // Ask for the best move of one position. Resolves to UCI text like "g1f3".
    bestMove(fen, timeoutMs) {
      if (dead) return Promise.resolve(null);
      return new Promise((resolve) => {
        let done = false;
        const finish = (uci) => {
          if (done) return;
          done = true;
          listener = null;
          clearTimeout(timer);
          resolve(uci);
        };

        listener = (line) => {
          if (line.startsWith('bestmove')) {
            const uci = line.split(/\s+/)[1];
            finish(uci === '(none)' ? null : uci);
          }
        };

        const timer = setTimeout(() => {
          // A late answer would land on the next position, so stop using this engine.
          dead = true;
          try { engine.processCommand('stop'); } catch (e) { /* engine is gone */ }
          finish(null);
        }, timeoutMs);

        engine.processCommand(`position fen ${fen}`);
        engine.processCommand(`go depth ${ENGINE_DEPTH}`);
      });
    },

    close() {
      listener = null;
      dead = true;
      // Do not send "quit": the wasm build ends the whole Node process when it gets it.
      try { if (typeof engine.terminate === 'function') engine.terminate(); } catch (e) { /* engine is gone */ }
    }
  };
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
  let session = null;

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
    const blunders = [];
    let checked = 0;
    let engineFailed = false;

    if (playerMoves.length > 0) {
      session = openEngine();

      for (const move of playerMoves) {
        if (blunders.length >= MAX_MISTAKES) break;
        if (checked >= MAX_POSITIONS) break;
        if (Date.now() > deadline) break;

        const best = await session.bestMove(move.fen, MOVE_TIMEOUT_MS);
        checked++;

        if (!best) { engineFailed = true; break; }
        if (best === move.uci) continue;  // the player found the engine move

        const bestSan = uciToSan(move.fen, best);
        blunders.push({
          move: move.moveNumber,
          played: move.san,
          best: bestSan,
          reason: `The engine preferred ${bestSan} to maintain the advantage.`
        });
      }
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
  } finally {
    if (session) session.close();
  }
};
