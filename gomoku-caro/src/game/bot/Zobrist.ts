import { Board } from '../board';
import { CellState } from '../../types';
 
export class Zobrist {
  private table: bigint[][][]; // [row][col][markIndex]
  private sideToMove: bigint;
  private size: number;
 
  constructor(size: number) {
    this.size = size;
    this.table = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => [0n, 0n])
    );
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        this.table[r][c][0] = this.rand64(); // PLAYER_X
        this.table[r][c][1] = this.rand64(); // PLAYER_O
      }
    }
    this.sideToMove = this.rand64();
  }
 
  // Create a pseudo-random 64-bit bigint
  private rand64(): bigint {
    const hi = BigInt(Math.floor(Math.random() * 0xffffffff));
    const lo = BigInt(Math.floor(Math.random() * 0xffffffff));
    return (hi << 32n) | lo;
  }
 
  // Compute full hash from a board instance and side-to-move
  computeHash(board: Board, sideToMove: CellState): bigint {
    let h = 0n;
    const size = board.getSize();
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const cell = board.getCell(r, c);
        if (cell === CellState.PLAYER_X) {
          h ^= this.table[r][c][0];
        } else if (cell === CellState.PLAYER_O) {
          h ^= this.table[r][c][1];
        }
      }
    }
    if (sideToMove === CellState.PLAYER_O) {
      h ^= this.sideToMove;
    }
    return h;
  }
 
  // Update hash by toggling the given cell mark (works for both place and unplace via xor)
  updateHash(currentHash: bigint, row: number, col: number, mark: CellState): bigint {
    if (mark === CellState.PLAYER_X) {
      return currentHash ^ this.table[row][col][0];
    }
    if (mark === CellState.PLAYER_O) {
      return currentHash ^ this.table[row][col][1];
    }
    return currentHash;
  }
 
  // Toggle side to move bit
  toggleSide(currentHash: bigint): bigint {
    return currentHash ^ this.sideToMove;
  }
}