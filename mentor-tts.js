// Optional free HD voice for the mentor.
// The Kokoro model runs inside the browser, so there is no server, no API key and no cost.
// The module and the model come from public CDNs. Nothing downloads until the user asks.
// API used: KokoroTTS.from_pretrained(model, { dtype, device, progress_callback })
// and tts.generate(text, { voice, speed }) from kokoro-js 1.2.1.

const CFG = {
  module: 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm',
  model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
  dtype: 'q8',              // the small model, about 80 MB
  device: 'wasm',
  voice: 'am_fenrir',       // a deep male American voice
  speed: 1.0                // 1 is normal talking speed
};

let tts = null;        // the loaded model
let loading = null;    // the promise while the model loads
let audioEl = null;    // the player for the line being spoken
let url = null;        // the object URL to free
let line = 0;          // goes up with every new line, so an old line cannot talk

const hd = {
  cfg: CFG,

  // True once the model has loaded and can speak.
  get ready() { return !!tts; },

  // Load the model. onProgress gets a number from 0 to 100.
  // The browser keeps the files in its cache, so later loads are quick and quiet.
  async load(onProgress) {
    if (tts) { if (onProgress) onProgress(100); return; }
    if (loading) return loading;
    loading = (async () => {
      const { KokoroTTS } = await import(CFG.module);
      // The model comes as a few files. Add up the bytes that arrived.
      const got = new Map();
      const total = new Map();
      let last = 0;
      const progress_callback = (info) => {
        try {
          if (!info || info.status !== 'progress' || !info.total) return;
          got.set(info.file, info.loaded || 0);
          total.set(info.file, info.total);
          let a = 0, b = 0;
          total.forEach((t, f) => { a += got.get(f) || 0; b += t; });
          const pct = b ? Math.min(99, Math.round((a / b) * 100)) : 0;
          // Some files are only known once they start, so the number can jump. Never go back.
          if (pct > last) last = pct;
          if (onProgress) onProgress(last);
        } catch (e) { /* progress is only a hint, so a bad report is ignored */ }
      };
      tts = await KokoroTTS.from_pretrained(CFG.model, {
        dtype: CFG.dtype,
        device: CFG.device,
        progress_callback
      });
      if (onProgress) onProgress(100);
    })().finally(() => { loading = null; });
    return loading;
  },

  // Speak one line. onFail runs when HD speech cannot start, so the caller
  // can fall back to the browser voice.
  async say(text, onFail) {
    if (!tts) { if (onFail) onFail(); return; }
    hd.stop();                 // never two voices at once
    const mine = line;
    try {
      const audio = await tts.generate(String(text), { voice: CFG.voice, speed: CFG.speed });
      if (mine !== line) return;   // stopped while the model was still working
      const blob = audio.toBlob ? audio.toBlob() : new Blob([audio], { type: 'audio/wav' });
      url = URL.createObjectURL(blob);
      audioEl = new Audio(url);
      audioEl.addEventListener('ended', hd.stop);
      await audioEl.play().catch(() => { if (onFail) onFail(); });
    } catch (e) {
      if (mine === line && onFail) onFail();
    }
  },

  // Stop the current line and free its memory.
  stop() {
    line++;
    if (audioEl) {
      try { audioEl.pause(); } catch (e) {}
      audioEl = null;
    }
    if (url) { URL.revokeObjectURL(url); url = null; }
  }
};

export { hd };
