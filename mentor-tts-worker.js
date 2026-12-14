// mentor-tts-worker.js — runs the Kokoro model OFF the main thread so the page never freezes.
import { KokoroTTS } from "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm";

let tts = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "load") {
      tts = await KokoroTTS.from_pretrained(m.model, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (p) => {
          if (p && typeof p.progress === "number") self.postMessage({ type: "progress", value: Math.round(p.progress) });
        },
      });
      self.postMessage({ type: "ready" });
    } else if (m.type === "say") {
      const audio = await tts.generate(m.text, { voice: m.voice, speed: m.speed });
      const wav = audio.toWav();
      self.postMessage({ type: "audio", id: m.id, wav }, wav instanceof ArrayBuffer ? [wav] : []);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: m.id, message: String((err && err.message) || err) });
  }
};
