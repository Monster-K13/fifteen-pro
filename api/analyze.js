const { createClient } = require('@supabase/supabase-js');

module.exports = async function handler(req, res) {
  // Allow CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // 1. The database cache is optional. Without keys we still return the analysis.
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY;
  const hasDb = Boolean(supabaseUrl && supabaseKey);
  if (!hasDb) {
    console.warn('Supabase env variables are missing, so the cache is skipped.');
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { gameUrl, platform, username } = body;

  if (!gameUrl) return res.status(400).json({ error: 'Game URL is required' });

  let supabase = null;
  if (hasDb) {
    try {
      supabase = createClient(supabaseUrl, supabaseKey);
    } catch (error) {
      console.error('Supabase client failed:', error.message);
      supabase = null;
    }
  }

  try {
    // 2. Check the cache, but never fail the request because of it.
    if (supabase) {
      try {
        const { data: existingGame, error: fetchError } = await supabase
          .from('analyzed_games')
          .select('analysis')
          .eq('game_url', gameUrl)
          .maybeSingle();

        if (fetchError) throw fetchError;

        if (existingGame && existingGame.analysis) {
          return res.status(200).json({ status: 'cached', analysis: existingGame.analysis });
        }
      } catch (error) {
        console.error('Cache read failed:', error.message);
      }
    }

    // 3. Mock analysis
    const analysis = {
      accuracy: 78.5,
      blunders: [{ move: 14, played: "Bg5", best: "Be3", reason: "Hung a pawn" }]
    };

    // 4. Save the result to the cache when the database is available.
    if (supabase) {
      try {
        const { error: insertError } = await supabase
          .from('analyzed_games')
          .insert([{ game_url: gameUrl, platform: platform || 'chess.com', username: username || 'unknown', analysis }]);

        if (insertError) throw insertError;
      } catch (error) {
        console.error('Cache write failed:', error.message);
      }
    }

    return res.status(200).json({ status: 'analyzed', analysis });

  } catch (error) {
    console.error("Orchestrator Error:", error);
    return res.status(500).json({ error: 'Database or Server Error', details: error.message });
  }
};
