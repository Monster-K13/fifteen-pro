#!/usr/bin/env node
// grade-lessons.mjs — adds a grade to every move of your lesson JSON files using Stockfish.
//
//   node grade-lessons.mjs lessons/*.json --engine stockfish --depth 14
//
// Needs: Node 18+, and a Stockfish program (install it, or download the binary and pass its path).
// Optional: "npm i chess.js" so the script can also write the engine's preferred move in words (bestSan).
// Grades: excellent, great, good, miss, incorrect, blunder. Existing "gradeOverride" fields are kept.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// ---- thresholds, in win-chance percentage points lost by the move (change if you like) ----
export const T = {
  excellent: 2,    // loses at most 2 points
  good: 6,         // 2 to 6
  blunder: 20,     // more than 20; between "good" and "blunder" is "incorrect"
  missMin: 6,      // a "miss" = opponent just erred (> missPrev points) and this move loses more than missMin
  missPrev: 10,
  greatGap: 15,    // "great" = best move and the 2nd best move is 15+ points worse (an only move)
};

export const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp)))) - 1);

export function classify({ loss, isBest, gap, prevLoss }) {
  if (loss > T.blunder) return "blunder";
  if (prevLoss > T.missPrev && loss > T.missMin) return "miss";
  if (loss > T.good) return "incorrect";
  if (loss > T.excellent) return "good";
  return isBest && gap >= T.greatGap ? "great" : "excellent";
}

class Engine {
  constructor(command) {
    const parts = command.split(" ").filter(Boolean);
    this.proc = spawn(parts[0], parts.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
    this.proc.on("error", (e) => { console.error("Could not start the engine:", e.message); process.exit(1); });
    this.listener = null;
    createInterface({ input: this.proc.stdout }).on("line", (l) => this.listener && this.listener(l));
  }
  send(s) { this.proc.stdin.write(s + "\n"); }
  ask(cmd, done, onLine) {
    return new Promise((resolve) => {
      this.listener = (l) => { if (onLine) onLine(l); if (done(l)) { this.listener = null; resolve(l); } };
      this.send(cmd);
    });
  }
  async init(multipv) {
    await this.ask("uci", (l) => l.startsWith("uciok"));
    this.send(`setoption name MultiPV value ${multipv}`);
    await this.ask("isready", (l) => l.startsWith("readyok"));
  }
  // Returns { lines: [{cp}], best } with scores from the point of view of the side to move.
  async analyze(movesUci, depth) {
    this.send("ucinewgame");
    this.send(movesUci.length ? `position startpos moves ${movesUci.join(" ")}` : "position startpos");
    const found = new Map();
    let sawMateZero = false;
    const re = /\bdepth (\d+).*?\bmultipv (\d+) score (cp|mate) (-?\d+)(?: (lowerbound|upperbound))?/;
    const last = await this.ask(`go depth ${depth}`, (l) => l.startsWith("bestmove"), (l) => {
      if (!l.startsWith("info")) return;
      const m = l.match(re); if (!m || m[5]) return;
      const mv = Number(m[4]);
      if (m[3] === "mate" && mv === 0) sawMateZero = true;
      const cp = m[3] === "cp" ? mv : (mv > 0 ? 10000 - mv : -10000 - mv);
      const d = Number(m[1]), k = Number(m[2]);
      if (!found.has(k) || d >= found.get(k).d) found.set(k, { d, cp });
    });
    const best = last.split(" ")[1];
    const lines = [...found.keys()].sort((a, b) => a - b).map((k) => ({ cp: found.get(k).cp }));
    if (best === "(none)" || best === undefined) return { lines: [{ cp: sawMateZero ? -10000 : (lines[0] ? lines[0].cp : -10000) }], best: null, terminal: true };
    return { lines, best, terminal: false };
  }
  quit() { this.send("quit"); }
}

function toUci(move) {
  const promo = /=([QRBN])/.exec(move.san);
  return move.from + move.to + (promo ? promo[1].toLowerCase() : "");
}

async function gradeFile(engine, file, depth, Chess) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const moves = data.moves, uci = moves.map(toUci);
  console.log(`\n${data.title}: ${moves.length} half-moves, depth ${depth}`);
  const P = [];
  for (let k = 0; k <= moves.length; k++) {
    P.push(await engine.analyze(uci.slice(0, k), depth));
    process.stdout.write(`\r  analysing position ${k}/${moves.length}   `);
  }
  console.log();
  const game = Chess ? new Chess() : null;
  const losses = [];
  moves.forEach((m, i) => {
    const before = P[i], after = P[i + 1];
    const sBest = before.lines[0].cp;
    const sPlayed = after.terminal ? 10000 : -after.lines[0].cp;
    const isBest = before.best === uci[i];
    const bestWP = wp(sBest);
    const loss = isBest ? 0 : Math.max(0, bestWP - wp(sPlayed));
    const gap = before.lines[1] ? bestWP - wp(before.lines[1].cp) : 0;
    const prevLoss = i > 0 ? losses[i - 1] : 0;
    losses.push(loss);
    if (!m.gradeOverride) m.grade = classify({ loss, isBest, gap, prevLoss });
    else m.grade = m.gradeOverride;
    m.wpLoss = Math.round(loss * 10) / 10;
    const white = i % 2 === 0;
    const evalCp = Math.max(-1000, Math.min(1000, white ? sPlayed : -sPlayed));
    m.evalCp = Math.round(evalCp);
    delete m.bestSan;
    if (game) {
      if (!isBest && before.best) {
        try {
          const g2 = new Chess(game.fen());
          const r = g2.move({ from: before.best.slice(0, 2), to: before.best.slice(2, 4), promotion: before.best[4] });
          if (r) m.bestSan = r.san;
        } catch (e) { /* ignore */ }
      }
      game.move({ from: m.from, to: m.to, promotion: (/=([QRBN])/.exec(m.san) || [])[1] ? /=([QRBN])/.exec(m.san)[1].toLowerCase() : undefined });
    }
  });
  const counts = {};
  moves.forEach((m, i) => { const s = i % 2 ? "black" : "white"; counts[s] = counts[s] || {}; counts[s][m.grade] = (counts[s][m.grade] || 0) + 1; });
  console.log("  white:", JSON.stringify(counts.white), "\n  black:", JSON.stringify(counts.black));
  data.gradedWith = { depth, thresholds: T };
  copyFileSync(file, file + ".bak");
  writeFileSync(file, JSON.stringify(data, null, 1));
  console.log(`  saved ${file} (backup: ${file}.bak)`);
}

async function main() {
  const args = process.argv.slice(2);
  const files = [];
  let engineCmd = "stockfish", depth = 14;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--engine") engineCmd = args[++i];
    else if (args[i] === "--depth") depth = Number(args[++i]);
    else files.push(args[i]);
  }
  if (!files.length) { console.log("Usage: node grade-lessons.mjs lesson1.json [lesson2.json ...] --engine stockfish --depth 14"); process.exit(0); }
  let Chess = null;
  try { Chess = createRequire(import.meta.url)("chess.js").Chess; } catch (e) { console.log("(chess.js not found: bestSan will be skipped. Run: npm i chess.js)"); }
  const engine = new Engine(engineCmd);
  await engine.init(2);
  for (const f of files) await gradeFile(engine, f, depth, Chess);
  engine.quit();
  process.exit(0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
