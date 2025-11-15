import { Board } from '../board';
import { CellState, Position } from '../../types';
import { Zobrist } from './Zobrist';
import { TranspositionTable } from './TranspositionTable';
import { evaluateBoard, EvaluationWeights as EvalWeights } from './Evaluator';
import { MoveProvider } from '../player';
import { countConsecutiveInDirection } from '../../utils/validator';
 
export type BotOptions = {
  searchDepth?: number;
  timeLimitMs?: number;
  maxCandidates?: number;
  requireOpenEnd?: boolean;
  candidateRadius?: number;
  weights?: Partial<EvalWeights>;
};
 
export class IntermediateBot {
  private options: Required<BotOptions>;
  private zobrist: Zobrist;
  private tt: TranspositionTable;
  private startTime = 0;
  private timeLimit = 0;
  private aborted = false;
  private pv: Position[] = [];
  private killers: Map<number, Position[]> = new Map(); // ply -> killer moves
 
  constructor(boardSize: number, options?: BotOptions) {
    this.options = {
      searchDepth: options?.searchDepth ?? 3,
      timeLimitMs: options?.timeLimitMs ?? 1000,
      maxCandidates: options?.maxCandidates ?? 50,
      requireOpenEnd: options?.requireOpenEnd ?? true,
      // how far from existing stones to consider moves
      // larger radius finds more defensive squares but increases branching
      candidateRadius: (options as any)?.candidateRadius ?? 4,
      weights: options?.weights ?? {}
    };
    this.zobrist = new Zobrist(boardSize);
    this.tt = new TranspositionTable();
  }
 
  // Return a MoveProvider compatible function for `Player`
  makeMoveProvider(): MoveProvider {
    return (board, mark) => {
      const mv = this.findBestMove(board, mark);
      if (!mv) return null;
      return { row: mv.row, col: mv.col };
    };
  }
 
  // Return an async MoveProvider that runs the search in a worker
  makeAsyncMoveProvider(): (board: Board, mark: CellState) => Promise<{row:number,col:number} | null> {
    return async (board, mark) => {
      try {
        // serialize board to flat numeric array (CellState values)
        const size = board.getSize();
        const grid = board.getGrid();
        // Map CellState enum values to numeric codes for worker transport: EMPTY=0, X=1, O=2
        const mapCell = (cell: CellState) => cell === CellState.EMPTY ? 0 : (cell === CellState.PLAYER_X ? 1 : 2);
        const flat: number[] = [];
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            flat.push(mapCell(grid[r][c]));
          }
        }
        // Dynamically import the worker client here to avoid a circular import
        // (botWorker -> IntermediateBot -> BotWorkerClient -> botWorker).
        const mod = await import('./BotWorkerClient');
        const client = mod.createBotWorkerClient();
        try {
          try { console.debug(`[IntermediateBot] sending worker request size=${size} mark=${mapCell(mark)}`); } catch {};
          const res = await client.findMove(flat, size, mapCell(mark), { ...this.options }, this.options.timeLimitMs + 2000);
          try { console.debug(`[IntermediateBot] worker returned ${res?.row},${res?.col}`); } catch {};
          if (!res) return null;
          return { row: res.row, col: res.col };
        } finally {
          client.terminate();
        }
      } catch (err) {
        console.error('Worker move failed', err);
        return null;
      }
    };
  }
 
  // Entry point: find best move using iterative deepening + time limit
  findBestMove(board: Board, player: CellState) {
    let bestMove: { row: number; col: number; score: number } | null = null;
    let lastCompleted: { row: number; col: number; score: number } | null = null;
    try {
      this.tt.newSearch();
      this.startTime = Date.now();
      this.timeLimit = this.options.timeLimitMs;
      this.aborted = false;
 
    const rootHash = this.zobrist.computeHash(board, player);
 
      for (let depth = 1; depth <= this.options.searchDepth; depth++) {
        const result = this.searchDepthLimited(board, player, depth, rootHash);
        if (!result) break;
        if (result.aborted) {
          break; // time ran out, return last completed
        }
        if (result.best) {
          bestMove = { row: result.best.row, col: result.best.col, score: result.score };
          lastCompleted = bestMove;
        }
      }
 
    // If search found nothing (timed out early), fall back to a quick candidate
    } catch (err) {
      console.error('Bot findBestMove error', err);
    }
 
    if (!lastCompleted && !bestMove) {
      const quickList = this.generateCandidates(board, Math.max(1, this.options.maxCandidates));
      if (quickList && quickList.length > 0) {
        const q = quickList[0];
        return { row: q.row, col: q.col, score: 0 };
      }
      // final fallback: center
      const mid = Math.floor(board.getSize() / 2);
      return { row: mid, col: mid, score: 0 };
    }
 
    return lastCompleted || bestMove;
  }
 
  private checkTime(): boolean {
    if (this.timeLimit <= 0) return false;
    if (Date.now() - this.startTime > this.timeLimit) {
      this.aborted = true;
      return true;
    }
    return false;
  }
 
  // Top-level search at fixed depth (uses alpha-beta)
  private searchDepthLimited(board: Board, player: CellState, depth: number, rootHash: bigint) {
    const alphaInit = -Infinity;
    const betaInit = Infinity;
    const isMaximizing = true;
    // detect forced blocks first (cheap check) and prefer them
    const opp = this.opponent(player);
    const forced = this.detectForcedBlocks(board, opp);
    // Always include forced blocks first
    let candidates: Array<{row:number,col:number,quick:number}> = [];
    if (forced && forced.length > 0) {
      candidates = forced.map(p => ({ row: p.row, col: p.col, quick: 9999 }));
      // supplement with other candidates targeted for current player
      const extra = this.generateCandidates(board, this.options.maxCandidates, player);
      for (const e of extra) {
        const key = `${e.row},${e.col}`;
        if (!candidates.some(x => `${x.row},${x.col}` === key)) candidates.push(e);
      }
    } else {
      // generate candidates biased for current player and also include opponent threats
      candidates = this.generateCandidates(board, this.options.maxCandidates, player);
    }
    candidates = this.orderRootCandidates(candidates, rootHash);
 
    let bestScore = -Infinity;
    let bestMove = null;
 
    for (const cand of candidates) {
      if (this.checkTime()) return { aborted: true };
      if (!board.placeMove(cand.row, cand.col, player)) continue;
      // Safety check: ensure this candidate doesn't allow opponent an immediate win
      let allowsImmediateWin = false;
      const oppCands = this.generateCandidates(board, Math.max(30, this.options.maxCandidates), this.opponent(player));
      for (const oc of oppCands) {
        if (!board.isCellEmpty(oc.row, oc.col)) continue;
        board.placeMove(oc.row, oc.col, this.opponent(player));
        const oppWins = this.isImmediateWin(board, { row: oc.row, col: oc.col }, this.opponent(player));
        board.unplaceMove(oc.row, oc.col);
        if (oppWins) { allowsImmediateWin = true; break; }
      }
      if (allowsImmediateWin) { board.unplaceMove(cand.row, cand.col); continue; }
      const childHash = this.zobrist.updateHash(rootHash, cand.row, cand.col, player);
      const sideHash = this.zobrist.toggleSide(childHash);
      const score = -this.alphaBeta(board, depth - 1, -betaInit, -alphaInit, this.opponent(player), sideHash);
      board.unplaceMove(cand.row, cand.col); // undo
 
      if (this.aborted) return { aborted: true };
 
      if (score > bestScore) {
        bestScore = score;
        bestMove = { row: cand.row, col: cand.col };
      }
    }
 
    return { aborted: this.aborted, best: bestMove, score: bestScore };
  }
 
  private opponent(p: CellState) {
    return p === CellState.PLAYER_X ? CellState.PLAYER_O : CellState.PLAYER_X;
  }
  private alphaBeta(board: Board, depth: number, alpha: number, beta: number, player: CellState, hash: bigint, ply: number = 0): number {
    if (this.checkTime()) return 0; // time cutoff
 
    // Terminal checks: simple win/draw detection can be delegated to external helper in future
    if (depth === 0) {
      // perform a small quiescence search to resolve tactical threats
      return this.quiescence(board, alpha, beta, player, hash, ply);
    }
 
    // TT lookup
    const ttEntry = this.tt.get(hash);
    if (ttEntry && ttEntry.depth >= depth) {
      if (ttEntry.flag === 'EXACT') return ttEntry.score;
      if (ttEntry.flag === 'LOWER' && ttEntry.score > alpha) alpha = ttEntry.score;
      if (ttEntry.flag === 'UPPER' && ttEntry.score < beta) beta = ttEntry.score;
      if (alpha >= beta) return ttEntry.score;
    }
 
    const candidates = this.generateCandidates(board, Math.max(10, this.options.maxCandidates));
    const ordered = this.orderCandidates(candidates, hash, ply);
 
    let value = -Infinity;
    let bestChild: Position | undefined = undefined;
 
    for (const cand of ordered) {
      if (this.checkTime()) break;
      if (!board.placeMove(cand.row, cand.col, player)) continue;
      const newHash = this.zobrist.updateHash(hash, cand.row, cand.col, player);
      const extension = this.shouldExtendAfterMove(board, { row: cand.row, col: cand.col }, player) ? 1 : 0;
      const score = -this.alphaBeta(board, depth - 1 + extension, -beta, -alpha, this.opponent(player), this.zobrist.toggleSide(newHash), ply + 1);
      board.unplaceMove(cand.row, cand.col);
 
      if (this.aborted) break;
 
      if (score > value) {
        value = score;
        bestChild = { row: cand.row, col: cand.col };
      }
 
      if (value > alpha) alpha = value;
      if (alpha >= beta) {
        // Beta cutoff: record killer move for this ply
        this.recordKiller(ply, { row: cand.row, col: cand.col });
        break; // cutoff
      }
    }
 
    // Store in TT with proper flagging based on original bounds
    const flag: 'EXACT' | 'LOWER' | 'UPPER' = (value <= alpha) ? 'UPPER' : ((value >= beta) ? 'LOWER' : 'EXACT');
    this.tt.put({ key: hash, depth, score: value, flag, bestMove: bestChild, generation: 0 });
 
    return value;
  }
 
  // Basic quiescence: only search tactical moves (wins, immediate blocks, moves creating open-3/open-4)
  private quiescence(board: Board, alpha: number, beta: number, player: CellState, hash: bigint, ply: number): number {
    // Stand pat: evaluate current position
    let standPat = evaluateBoard(board, player, this.options.weights as Partial<EvalWeights>, { size: board.getSize(), winLength: 5, requireOpenEnd: this.options.requireOpenEnd });
    if (standPat >= beta) return standPat;
    if (alpha < standPat) alpha = standPat;
 
    // Generate tactical candidates: wins for player or blocks for opponent
    const tactics = this.generateCandidates(board, 50).filter(c => {
      // quick test: if placing here creates immediate win or open-3/open-4 for either side
      board.placeMove(c.row, c.col, player);
      const isWin = this.isImmediateWin(board, { row: c.row, col: c.col }, player);
      board.unplaceMove(c.row, c.col);
      return isWin;
    });
 
    // If no tactical moves, return standPat
    if (tactics.length === 0) return standPat;
 
    // Search tactical moves
    for (const mv of tactics) {
      if (this.checkTime()) break;
      if (!board.placeMove(mv.row, mv.col, player)) continue;
      const newHash = this.zobrist.updateHash(hash, mv.row, mv.col, player);
      const score = -this.alphaBeta(board, 1, -beta, -alpha, this.opponent(player), this.zobrist.toggleSide(newHash), ply + 1);
      board.unplaceMove(mv.row, mv.col);
 
      if (this.aborted) break;
      if (score >= beta) return score;
      if (score > alpha) alpha = score;
    }
 
    return alpha;
  }
 
  // Detect forced blocks: squares where, if we don't play there, opponent will have an immediate winning move or double-threat
  private detectForcedBlocks(board: Board, opponent: CellState): Array<{ row: number; col: number }> {
    // Simple approach: collect all empty squares where opponent has an immediate winning move
    const cand = this.generateCandidates(board, 200);
    const blocks: Array<{ row: number; col: number }> = [];
    for (const c of cand) {
      if (!board.isCellEmpty(c.row, c.col)) continue;
      // if opponent plays here and wins immediately, we must consider blocking it
      board.placeMove(c.row, c.col, opponent);
      const wins = this.isImmediateWin(board, { row: c.row, col: c.col }, opponent);
      board.unplaceMove(c.row, c.col);
      if (wins) blocks.push({ row: c.row, col: c.col });
    }
    return blocks;
  }
   
  // Detect opponent tactical threats (open-3, open-4) and return high-priority blocking squares
  private detectOpponentThreats(board: Board, opponent: CellState): Array<{ row: number; col: number }> {
    const size = board.getSize();
    const threats: Array<{ row: number; col: number }> = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!board.isCellEmpty(r, c)) continue;
        // place temporarily and check if opponent would have open-3 or open-4 at nearby cells
        board.placeMove(r, c, opponent);
        // scan neighbors for immediate wins or open-4/open-3
        const neighbors = this.generateNeighbors(r, c, Math.max(1, this.options.candidateRadius));
        for (const n of neighbors) {
          if (!board.isValidPosition(n.row, n.col)) continue;
          if (board.getCell(n.row, n.col) !== opponent) continue;
          // check line counts around n
          for (const dir of [{ rowDelta:0, colDelta:1 }, { rowDelta:1, colDelta:0 }, { rowDelta:1, colDelta:1 }, { rowDelta:1, colDelta:-1 }]) {
            const res = countConsecutiveInDirection(board, { row: n.row, col: n.col }, dir as any, opponent);
            if (res.count >= 4 || (res.count === 3 && (res.hasOpenStart || res.hasOpenEnd))) {
              threats.push({ row: r, col: c });
              break;
            }
          }
          if (threats.length && threats[threats.length-1].row === r && threats[threats.length-1].col === c) break;
        }
        board.unplaceMove(r, c);
      }
    }
    // unique
    const set = new Set(threats.map(t => `${t.row},${t.col}`));
    return Array.from(set).map(s => { const [r,c] = s.split(',').map(Number); return { row: r, col: c }; });
  }
 
  private generateNeighbors(row: number, col: number, radius: number) {
    const out: Array<{row:number,col:number}> = [];
    for (let dr = -radius; dr <= radius; dr++) for (let dc = -radius; dc <= radius; dc++) out.push({ row: row+dr, col: col+dc });
    return out;
  }
 
  private isImmediateWin(board: Board, move: Position, player: CellState): boolean {
    // after move is placed, check if any direction forms winLength
    for (const dir of [ { rowDelta:0, colDelta:1 }, { rowDelta:1, colDelta:0 }, { rowDelta:1, colDelta:1 }, { rowDelta:1, colDelta:-1 } ]) {
      const res = countConsecutiveInDirection(board, move, dir as any, player);
      if (res.count >= 5) return true;
    }
    return false;
  }
 
  // Order root candidates: prefer TT best move, PV, killers, then quick score
  private orderRootCandidates(cands: Array<{ row: number; col: number; quick: number }>, rootHash: bigint) {
    const tt = this.tt.get(rootHash);
    const best = tt?.bestMove;
    const list = [...cands];
    list.sort((a, b) => b.quick - a.quick);
    if (best) {
      // move best to front if present
      const idx = list.findIndex(x => x.row === best.row && x.col === best.col);
      if (idx > 0) list.unshift(list.splice(idx, 1)[0]);
    }
    return list;
  }
 
  // Order candidates using TT best move, killers, then quick score
  private orderCandidates(cands: Array<{ row: number; col: number; quick: number }>, hash: bigint, ply: number) {
    const tt = this.tt.get(hash);
    const best = tt?.bestMove;
    const killers = this.killers.get(ply) ?? [];
    const list = [...cands];
    // place TT best first
    if (best) {
      const idx = list.findIndex(x => x.row === best.row && x.col === best.col);
      if (idx > -1) list.unshift(list.splice(idx, 1)[0]);
    }
    // then killers
    for (const k of killers) {
      const idx = list.findIndex(x => x.row === k.row && x.col === k.col);
      if (idx > -1) list.unshift(list.splice(idx, 1)[0]);
    }
    // finally sort remaining by quick score
    list.sort((a, b) => b.quick - a.quick);
    return list;
  }
 
  private recordKiller(ply: number, move: Position) {
    const arr = this.killers.get(ply) ?? [];
    // avoid duplicates
    if (!arr.some(m => m.row === move.row && m.col === move.col)) {
      arr.unshift(move);
      if (arr.length > 2) arr.pop();
      this.killers.set(ply, arr);
    }
  }
 
  // Simple selective extension: extend if move creates open-four or open-three
  private shouldExtendAfterMove(board: Board, move: Position, player: CellState): boolean {
    const winLength = 5;
    for (const dir of [ { rowDelta:0, colDelta:1 }, { rowDelta:1, colDelta:0 }, { rowDelta:1, colDelta:1 }, { rowDelta:1, colDelta:-1 } ]) {
      const res = countConsecutiveInDirection(board, move, dir as any, player);
      if (res.count >= winLength - 1) return true; // open-four or five
      if (res.count === winLength - 2 && (res.hasOpenStart || res.hasOpenEnd)) return true; // open-three
    }
    return false;
  }
 
  // Quick evaluator used for depth-0 and ordering (very lightweight)
  private quickEvaluate(board: Board, player: CellState): number {
    // Very simple heuristic: count player's stones - opponent stones
    const size = board.getSize();
    let my = 0;
    let opp = 0;
    const oppMark = this.opponent(player);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const cell = board.getCell(r, c);
        if (cell === player) my++;
        else if (cell === oppMark) opp++;
      }
    }
    return (my - opp) * 10;
  }
 
  // Candidate generator: returns nearby empty cells with a quick score
  private generateCandidates(board: Board, limit: number, forPlayer?: CellState) {
    const size = board.getSize();
    const seen = new Set<string>();
    const candidates: Array<{ row: number; col: number; quick: number }> = [];
 
    // collect occupied cells
    const occupied: Position[] = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!board.isCellEmpty(r, c)) occupied.push({ row: r, col: c });
      }
    }
 
    const radius = this.options.candidateRadius;
    if (occupied.length === 0) {
      const mid = Math.floor(size / 2);
      return [{ row: mid, col: mid, quick: 0 }];
    }
 
    for (const pos of occupied) {
      for (let dr = -radius; dr <= radius; dr++) {
        for (let dc = -radius; dc <= radius; dc++) {
          const r = pos.row + dr;
          const c = pos.col + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const key = `${r},${c}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!board.isCellEmpty(r, c)) continue;
          const quick = this.quickLocalScore(board, r, c, forPlayer);
          candidates.push({ row: r, col: c, quick });
        }
      }
    }
 
    // keep top 'limit' by quick score
    candidates.sort((a, b) => b.quick - a.quick);
    // If caller requested opponent threat detection, include them with high quick score
    if (forPlayer) {
      const opp = this.opponent(forPlayer);
      const threats = this.detectOpponentThreats(board, opp);
      for (const t of threats) {
        const key = `${t.row},${t.col}`;
        if (!seen.has(key) && board.isCellEmpty(t.row, t.col)) candidates.unshift({ row: t.row, col: t.col, quick: 9999 });
      }
    }
 
    return candidates.slice(0, limit);
  }
 
  // Quick local scorer (counts adjacent stones)
  private quickLocalScore(board: Board, row: number, col: number, forPlayer?: CellState) {
    const size = board.getSize();
    let score = 0;
    // penalize distant moves to avoid 'dump' plays
    const center = Math.floor(size/2);
    const dist = Math.abs(row-center) + Math.abs(col-center);
    score -= Math.floor(dist/2);
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        if (dr === 0 && dc === 0) continue;
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const cell = board.getCell(r, c);
        if (!forPlayer) {
          if (cell === CellState.PLAYER_X) score += 3;
          else if (cell === CellState.PLAYER_O) score += 3;
        } else {
          // bias towards building for forPlayer and blocking opponent
          if (cell === forPlayer) score += 6;
          else if (cell === this.opponent(forPlayer)) score += 5;
        }
      }
    }
    return score;
  }
}