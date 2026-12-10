const { createClient } = require('@supabase/supabase-js');

module.exports = async function handler(req, res) {
  // Allow CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // 1. Check if Environment Variables exist in Vercel
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY; 

  if (!supabaseUrl || !supabaseKey) {
    console.error("Missing Supabase Env Variables");
    return res.status(500).json({ error: 'Server configuration error: Missing database keys.' });
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const { gameUrl, platform, username } = req.body;

  if (!gameUrl) return res.status(400).json({ error: 'Game URL is required' });

  try {
    // 2. Check Database
    const { data: existingGame, error: fetchError } = await supabase
      .from('analyzed_games')
      .select('analysis')
      .eq('game_url', gameUrl)
      .maybeSingle(); // Use maybeSingle so it doesn't crash if no rows are found

    if (fetchError) throw fetchError;

    if (existingGame) {
      return res.status(200).json({ status: 'cached', analysis: existingGame.analysis });
    }

    // 3. Mock Analysis
    const mockAnalysis = {
      accuracy: 78.5,
      blunders: [{ move: 14, played: "Bg5", best: "Be3", reason: "Hung a pawn" }]
    };

    // 4. Save to Database
    const { error: insertError } = await supabase
      .from('analyzed_games')
      .insert([{ game_url: gameUrl, platform: platform || 'chess.com', username: username || 'unknown', analysis: mockAnalysis }]);

    if (insertError) throw insertError;

    return res.status(200).json({ status: 'analyzed', analysis: mockAnalysis });

  } catch (error) {
    console.error("Orchestrator Error:", error);
    return res.status(500).json({ error: 'Database or Server Error', details: error.message });
  }
};
