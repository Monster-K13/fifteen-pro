// Rebuild the mentor voice files in assets/voice/ with one cloud voice.
// Run: ELEVENLABS_API_KEY=... node tools/make-voice.js [voiceId]
// The voice id defaults to ElevenLabs voice lOEtO6uKXvOvJeMZaY4u.
const fs = require('fs');
const path = require('path');

const VOICE_ID = process.argv[2] || 'lOEtO6uKXvOvJeMZaY4u';
const MODEL = process.env.VOICE_MODEL || 'eleven_multilingual_v2';
const KEY = process.env.ELEVENLABS_API_KEY;
const OUT = path.join(__dirname, '..', 'assets', 'voice');

if (!KEY) {
  console.error('Set ELEVENLABS_API_KEY first.');
  process.exit(1);
}

// The fixed lines live in premium.html, so read them from there.
const html = fs.readFileSync(path.join(__dirname, '..', 'premium.html'), 'utf8');
const start = html.indexOf('const VOICE_FILES = {');
const end = html.indexOf('\n};', start);
if (start < 0 || end < 0) {
  console.error('Could not find VOICE_FILES in premium.html');
  process.exit(1);
}
const map = JSON.parse(html.slice(html.indexOf('{', start), end + 2));
// Two catch-all lines that cover the move names the page says at run time.
map['Not that one.'] = 'not-that-one.mp3';
map['That is not the move. Look at the checks, then try again.'] = 'wrong-move.mp3';

const voiceSettings = { stability: 0.45, similarity_boost: 0.8, style: 0.25, use_speaker_boost: true };

fs.mkdirSync(OUT, { recursive: true });

(async () => {
  let failed = 0;
  for (const [line, file] of Object.entries(map)) {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: {
        'xi-api-key': KEY,
        'content-type': 'application/json',
        accept: 'audio/mpeg',
      },
      body: JSON.stringify({ text: line, model_id: MODEL, voice_settings: voiceSettings }),
    });
    if (!res.ok) {
      failed++;
      console.error(`${file}: ${res.status} ${(await res.text()).slice(0, 200)}`);
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(path.join(OUT, file), buf);
    console.log(`${file}: ${(buf.length / 1024).toFixed(0)} KB`);
  }
  if (failed) {
    console.error(`${failed} file(s) failed.`);
    process.exit(1);
  }
})();
