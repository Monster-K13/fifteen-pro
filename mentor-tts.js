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
let ctx = null;        // the sound player that iPhone allows after a tap
let source = null;     // the sound now playing through ctx

const hd = {
  cfg: CFG,

  // True once the model has loaded and can speak.
  get ready() { return !!tts; },

  // Use a player that was already started inside a tap. iPhone then allows it to speak.
  useContext(c) { if (c) ctx = c; },

  // Call this inside a tap. iPhone only lets a page play sound that follows a tap,
  // so the player is started here, long before the first line is ready.
  unlock() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!ctx) ctx = new AC();
      if (ctx.state === 'suspended') ctx.resume();
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);   // one silent sample
      const s = ctx.createBufferSource();
      s.buffer = silent;
      s.connect(ctx.destination);
      s.start(0);
    } catch (e) { /* no player on this device, so the audio element is used instead */ }
  },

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

      // First choice: the unlocked player, because iPhone Safari allows it after a tap.
      if (ctx && ctx.state !== 'closed') {
        try {
          if (ctx.state === 'suspended') await ctx.resume();
          const data = await blob.arrayBuffer();
          const decoded = await ctx.decodeAudioData(data);
          if (mine !== line) return;
          source = ctx.createBufferSource();
          source.buffer = decoded;
          source.connect(ctx.destination);
          source.onended = () => { if (mine === line) hd.stop(); };
          source.start(0);
          return;
        } catch (e) { /* fall through to the audio element below */ }
      }

      // Second choice: a plain audio element, for browsers without a player here.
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
    if (source) {
      try { source.onended = null; source.stop(); } catch (e) {}
      try { source.disconnect(); } catch (e) {}
      source = null;
    }
    if (audioEl) {
      try { audioEl.pause(); } catch (e) {}
      audioEl = null;
    }
    if (url) { URL.revokeObjectURL(url); url = null; }
  }
};

export { hd };
