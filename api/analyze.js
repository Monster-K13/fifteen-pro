const USER_AGENT = 'KnightsWatch-App/1.0 (contact@knightswatch.com)';
const CHESS_API = 'https://api.chess.com/pub';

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
    //    The newest month is often empty at the start of a month.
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

    if (!me || !opponent) {
      throw new Error('The latest game has no player names');
    }

    const rawResult = me.result || 'unknown';
    const result = DRAW_RESULTS.includes(rawResult) ? 'draw' : rawResult;

    // 4. Real game data. The accuracy and the blunder are still placeholders.
    const analysis = {
      accuracy: Math.floor(Math.random() * 20) + 70,
      gameUrl: latestGame.url || '',
      opponent: opponent.username || 'your opponent',
      opponentRating: opponent.rating || null,
      color: isWhite ? 'white' : 'black',
      result,
      rawResult,
      endTime: latestGame.end_time || null,
      timeClass: latestGame.time_class || '',
      pgn: latestGame.pgn || '',
      blunders: [
        {
          move: 14,
          played: 'Bg5',
          best: 'Be3',
          reason: 'You played Bg5, but the engine preferred Be3 to control the center.'
        }
      ]
    };

    return res.status(200).json({ status: 'analyzed', username: cleanName, analysis });
  } catch (error) {
    console.error('Backend Error:', error);

    // A timeout from Chess.com is not our fault, so report it as a bad gateway.
    const status = error.status >= 500 ? 502 : 500;
    return res.status(status).json({ error: 'Failed to fetch game', details: error.message });
  }
};
