# Lesson tools

These scripts are for your computer only. The website does not load them.

## Grade the lesson files with Stockfish

Run this from the repo root:

```
node tools/grade-lessons.mjs lessons/*.json --engine <path to stockfish> --depth 14
```

- `<path to stockfish>` is the Stockfish program on your computer. The default is `stockfish`.
- The script writes a grade to each move, saves the JSON files in place, and keeps a `.bak` copy of each file.
- The script runs best with chess.js. If it is not installed, run `npm i chess.js` first. Without chess.js, the script still grades the moves but does not write the engine's preferred move as text (`bestSan`).
