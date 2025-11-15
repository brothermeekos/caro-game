import { Board } from '../board';
import { CellState, Position, BoardConfig } from '../../types';
import { DIRECTIONS } from '../../utils/patterns';
import { countConsecutiveInDirection, checkWin } from '../../utils/validator';
 
export type EvaluationWeights = {
  five: number;
  openFour: number;
  closedFour: number;
  openThree: number;
  closedThree: number;
  openTwo: number;
  closedTwo: number;
  twoOpenThreesBonus: number;
  mobility: number;
  centerWeight: number;
  depthBonus: number;
};
 
export const DEFAULT_WEIGHTS: EvaluationWeights = {
  five: 1000000000,
  openFour: 20000000,    // increased to prioritize creating open-fours
  closedFour: 7000000,
  openThree: 200000,     // stronger valuation for open threes
  closedThree: 20000,
  openTwo: 1500,
  closedTwo: 200,
  twoOpenThreesBonus: 150000000, // greatly favor double-open-three forks
  mobility: 30,
  centerWeight: 8,
  depthBonus: 20
};
 
interface PatternCounts {
  five: number;
  openFour: number;
  closedFour: number;
  openThree: number;
  closedThree: number;
  openTwo: number;
  closedTwo: number;
}
 
// Evaluate board for `playerMark`. Returns score from player's perspective.
export function evaluateBoard(
  board: Board,
  playerMark: CellState,
  weights: Partial<EvaluationWeights> = {},
  config: Partial<BoardConfig> = {}
): number {
  const w: EvaluationWeights = { ...DEFAULT_WEIGHTS, ...(weights as EvaluationWeights) };
  const boardSize = board.getSize();
  const winLength = config.winLength ?? 5;
  const requireOpenEnd = config.requireOpenEnd ?? true;
 
  const opp = playerMark === CellState.PLAYER_X ? CellState.PLAYER_O : CellState.PLAYER_X;
 
  const playerCounts = countPatterns(board, playerMark, winLength);
  const oppCounts = countPatterns(board, opp, winLength);
 
  // Threat detection by simulating moves on empty nearby cells
  // Detect tactical threats around the board. Use a slightly larger local radius
  // in threat detection so defensive patterns are caught earlier.
  const playerThreatScore = detectThreats(board, playerMark, winLength, requireOpenEnd, w);
  const oppThreatScore = detectThreats(board, opp, winLength, requireOpenEnd, w);
 
  const patternScorePlayer =
    playerCounts.five * w.five +
    playerCounts.openFour * w.openFour +
    playerCounts.closedFour * w.closedFour +
    playerCounts.openThree * w.openThree +
    playerCounts.closedThree * w.closedThree +
    playerCounts.openTwo * w.openTwo +
    playerCounts.closedTwo * w.closedTwo;
 
  const patternScoreOpp =
    oppCounts.five * w.five +
    oppCounts.openFour * w.openFour +
    oppCounts.closedFour * w.closedFour +
    oppCounts.openThree * w.openThree +
    oppCounts.closedThree * w.closedThree +
    oppCounts.openTwo * w.openTwo +
    oppCounts.closedTwo * w.closedTwo;
 
  // Mobility: empty neighbors count
  const mobilityScore = computeMobility(board, playerMark) * w.mobility - computeMobility(board, opp) * w.mobility;
 
  const centerBonus = computeCenterControl(board, playerMark) * w.centerWeight - computeCenterControl(board, opp) * w.centerWeight;
 
  // If either side already has a five, return a decisive value to prioritize
  // immediate wins/blocks during search.
  if (playerCounts.five > 0) return w.five * 10;
  if (oppCounts.five > 0) return -w.five * 10;

  let score = 0;
  score += patternScorePlayer - patternScoreOpp;
  // Favor defense: weight opponent threats more heavily so the bot prioritizes
  // blocking dangerous lines. The multiplier can be tuned (1.5-2.0 recommended).
  const threatDefenseMultiplier = 1.8;
  score += playerThreatScore - threatDefenseMultiplier * oppThreatScore;
  score += mobilityScore + centerBonus;
 
  return score;
}
 
// Count contiguous patterns by scanning start-of-run positions
function countPatterns(board: Board, mark: CellState, winLength: number): PatternCounts {
  const size = board.getSize();
  const counts: PatternCounts = { five: 0, openFour: 0, closedFour: 0, openThree: 0, closedThree: 0, openTwo: 0, closedTwo: 0 };
 
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (board.getCell(r, c) !== mark) continue;
      for (const dir of DIRECTIONS) {
        const prevR = r - dir.rowDelta;
        const prevC = c - dir.colDelta;
        if (board.isValidPosition(prevR, prevC) && board.getCell(prevR, prevC) === mark) continue; // not start
        const res = countConsecutiveInDirection(board, { row: r, col: c }, dir, mark);
        const cnt = res.count;
        const openStart = res.hasOpenStart;
        const openEnd = res.hasOpenEnd;
 
        if (cnt >= winLength) {
          counts.five++;
        } else if (cnt === winLength - 1) {
          if (openStart && openEnd) counts.openFour++;
          else counts.closedFour++;
        } else if (cnt === winLength - 2) {
          if (openStart && openEnd) counts.openThree++;
          else counts.closedThree++;
        } else if (cnt === winLength - 3) {
          if (openStart && openEnd) counts.openTwo++;
          else counts.closedTwo++;
        }
      }
    }
  }
 
  return counts;
}
 
// Threat detection by simulating moves at empty nearby cells
function detectThreats(board: Board, mark: CellState, winLength: number, requireOpenEnd: boolean, weights: EvaluationWeights): number {
  const size = board.getSize();
  const occupied: Position[] = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (board.getCell(r, c) !== CellState.EMPTY) occupied.push({ row: r, col: c });
 
  const seen = new Set<string>();
  const radius = 2;
  let threatScore = 0;
  const openThreePositions: string[] = [];
 
  if (occupied.length === 0) return 0;
 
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
 
        // simulate
        board.placeMove(r, c, mark);
        const isWin = checkWin(board, { row: r, col: c }, mark, winLength, requireOpenEnd);
        if (isWin) {
          threatScore += weights.five; // immediate win
        } else {
          // evaluate contiguous line at this position
          for (const dir of DIRECTIONS) {
            const res = countConsecutiveInDirection(board, { row: r, col: c }, dir, mark);
            const cnt = res.count;
            const openStart = res.hasOpenStart;
            const openEnd = res.hasOpenEnd;
            if (cnt >= winLength) threatScore += weights.five;
            else if (cnt === winLength - 1) {
              if (openStart && openEnd) threatScore += weights.openFour;
              else threatScore += weights.closedFour;
            } else if (cnt === winLength - 2) {
              if (openStart && openEnd) {
                threatScore += weights.openThree;
                openThreePositions.push(key);
              } else threatScore += weights.closedThree;
            }
          }
        }
        board.unplaceMove(r, c);
      }
    }
  }
 
  // double open-three bonus
  const uniqueOpenThrees = new Set(openThreePositions).size;
  if (uniqueOpenThrees >= 2) threatScore += weights.twoOpenThreesBonus;
 
  return threatScore;
}
 
function computeMobility(board: Board, mark: CellState): number {
  const size = board.getSize();
  const seen = new Set<string>();
  let mobility = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (board.getCell(r, c) !== mark) continue;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
          const key = `${rr},${cc}`;
          if (seen.has(key)) continue;
          if (board.isCellEmpty(rr, cc)) {
            seen.add(key);
            mobility++;
          }
        }
      }
    }
  }
  return mobility;
}
 
function computeCenterControl(board: Board, mark: CellState): number {
  const size = board.getSize();
  const center = (size - 1) / 2;
  let score = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (board.getCell(r, c) !== mark) continue;
      const dist = Math.abs(r - center) + Math.abs(c - center);
      score += Math.max(0, (size / 2) - dist);
    }
  }
  return score;
}