import { createClient } from '@supabase/supabase-js';

// Vercel will securely read these from your Environment Variables later
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY; // We use the Secret Key for backend writes
const supabase = createClient(supabaseUrl, supabaseKey);

export default async function handler(req, res) {
  // Allow CORS so your frontend can talk to this backend
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { gameUrl, platform, username } = req.body;

  if (!gameUrl) return res.status(400).json({ error: 'Game URL is required' });

  try {
    // 1. THE BOUNCER: Check if we already analyzed this game
    const { data: existingGame, error: fetchError } = await supabase
      .from('analyzed_games')
      .select('analysis')
      .eq('game_url', gameUrl)
      .single();

    if (existingGame) {
      // Found it in the database! Return it instantly.
      return res.status(200).json({ 
        status: 'cached', 
        message: 'Loaded from database',
        analysis: existingGame.analysis 
      });
    }

    // 2. IF NOT FOUND: Simulate Stockfish Analysis
    // (In the future, we will plug actual Stockfish in here)
    const mockAnalysis = {
      accuracy: 78.5,
      blunders: [
        { move: 14, played: "Bg5", best: "Be3", reason: "Hung a pawn" },
        { move: 22, played: "Qd4", best: "Qe2", reason: "Allowed a knight fork" }
      ]
    };

    // 3. SAVE TO DATABASE
    const { error: insertError } = await supabase
      .from('analyzed_games')
      .insert([
        { 
          game_url: gameUrl, 
          platform: platform || 'chess.com', 
          username: username || 'unknown', 
          analysis: mockAnalysis 
        }
      ]);

    if (insertError) throw insertError;

    // 4. RETURN TO FRONTEND
    return res.status(200).json({ 
      status: 'analyzed', 
      message: 'New analysis complete',
      analysis: mockAnalysis 
    });

  } catch (error) {
    console.error("Orchestrator Error:", error);
    return res.status(500).json({ error: 'Failed to analyze game' });
  }
}
