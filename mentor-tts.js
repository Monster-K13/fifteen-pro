// mentor-tts.js — free in-browser mentor voice (Kokoro, Apache-2.0), runs in a Web Worker.
// Same API as before: hd.load(onProgress), hd.say(text, onFail), hd.stop(), hd.ready, hd.cfg
// New: hd.enabled (set true after the user opts in), hd.dispose() frees memory.
const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
const CFG = {
  voice: "bm_george",
  speed: 0.95,
  playbackRate: 0.94,   // below 1 = deeper voice
  maxChars: 240,        // longer lines use the basic voice (keeps phones smooth)
  idleMs: 60000,        // free the model after 60 s of silence
};

let worker = null, loadPromise = null, ticket = 0, current = null, idleTimer = null, nextId = 1;
let onProgress = null;
const pending = new Map();

function lowMemoryDevice() {
  return typeof navigator.deviceMemory === "number" && navigator.deviceMemory <= 2;
}

function spawn() {
  worker = new Worker(new URL("./mentor-tts-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress" && onProgress) onProgress(m.value);
    else if (m.type === "audio" || m.type === "error") {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.type === "audio" ? p.resolve(m.wav) : p.reject(new Error(m.message)); }
    }
  };
  worker.onerror = () => { hd.dispose(); };
}

function resetIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => hd.dispose(), CFG.idleMs);
}

export const hd = {
  ready: false,
  enabled: false,
  cfg: CFG,

  load(progressCb) {
    if (hd.ready) return Promise.resolve();
    if (lowMemoryDevice()) return Promise.reject(new Error("Not enough memory on this device"));
    onProgress = progressCb || null;
    if (!loadPromise) {
      spawn();
      loadPromise = new Promise((resolve, reject) => {
        const w = worker;
        const prev = w.onmessage;
        w.onmessage = (e) => {
          if (e.data.type === "ready") { hd.ready = true; w.onmessage = prev; resetIdle(); resolve(); }
          else if (e.data.type === "error" && e.data.id === undefined) { loadPromise = null; hd.dispose(); reject(new Error(e.data.message)); }
          else prev(e);
        };
        w.postMessage({ type: "load", model: MODEL });
      });
    }
    return loadPromise;
  },

  dispose() {
    clearTimeout(idleTimer);
    if (worker) { worker.terminate(); worker = null; }
    pending.forEach((p) => p.reject(new Error("stopped")));
    pending.clear();
    hd.ready = false; loadPromise = null;
  },

  stop() {
    ticket++;
    if (current) { current.pause(); current = null; }
  },

  async say(text, onFail) {
    const clean = String(text).trim();
    if (!hd.ready) {
      if (hd.enabled && !loadPromise) hd.load().catch(() => {});   // wake the model for the next line
      if (onFail) onFail();
      return;
    }
    if (clean.length > CFG.maxChars) { if (onFail) onFail(); return; }
    const my = ++ticket;
    if (current) { current.pause(); current = null; }
    clearTimeout(idleTimer);
    const parts = clean.match(/[^.!?…]+[.!?…]*/g) || [clean];
    try {
      for (const part of parts) {
        const piece = part.trim();
        if (!piece) continue;
        const wav = await new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          worker.postMessage({ type: "say", id, text: piece, voice: CFG.voice, speed: CFG.speed });
        });
        if (my !== ticket) return;
        const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
        // A phone can refuse to play this clip (autoplay lock, bad audio). That must
        // not end in silence: it counts as a failure, so the caller reads the line.
        const played = await new Promise((resolve) => {
          const el = new Audio(url);
          el.preservesPitch = false; el.mozPreservesPitch = false; el.webkitPreservesPitch = false;
          el.playbackRate = CFG.playbackRate;
          current = el;
          let settled = false, guard = null;
          const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearTimeout(guard);
            URL.revokeObjectURL(url);
            resolve(ok);
          };
          guard = setTimeout(() => finish(true), 60000);   // one long clip must not block the queue
          el.onended = () => finish(true);
          el.onerror = () => finish(false);
          el.play().catch(() => finish(false));
        });
        if (current) current = null;
        if (my !== ticket) return;
        if (!played) { if (onFail) onFail(); return; }
      }
      resetIdle();
    } catch (e) {
      if (my === ticket && onFail) onFail();
    }
  },
};
