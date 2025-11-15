import { CellState, PlayerInfo } from '../types';
import { Board } from './board';
 
// A move provider returns a chosen position for the current player
export type MoveProvider = (board: Board, mark: CellState) => { row: number; col: number } | null;
// Async move provider used by workers / promises
export type AsyncMoveProvider = (board: Board, mark: CellState) => Promise<{ row: number; col: number } | null>;
 
/**
 * Represents a player in the game
 */
export class Player implements PlayerInfo {
  readonly name: string;
  readonly mark: CellState.PLAYER_X | CellState.PLAYER_O;
  private moveProvider?: MoveProvider;
  private asyncMoveProvider?: AsyncMoveProvider;
 
  constructor(name: string, mark: CellState.PLAYER_X | CellState.PLAYER_O, moveProvider?: MoveProvider, asyncMoveProvider?: AsyncMoveProvider) {
    this.name = name;
    this.mark = mark;
    this.moveProvider = moveProvider;
    this.asyncMoveProvider = asyncMoveProvider;
  }
 
  /**
   * Returns a string representation of the player
   */
  toString(): string {
    return `${this.name} (${this.mark})`;
  }
 
  // If this player has a move provider (bot/local AI), request a move
  getMove(board: Board): { row: number; col: number } | null {
    try {
      console.debug(`[Player] getMove called for ${this.name} mark=${this.mark} hasSync=${!!this.moveProvider}`);
      if (!this.moveProvider) return null;
      return this.moveProvider(board, this.mark);
    } catch (err) {
      console.error('MoveProvider error', err);
      return null;
    }
  }
 
  // Async variant: returns a Promise resolving to a move or null.
  async getMoveAsync(board: Board): Promise<{ row: number; col: number } | null> {
    try {
      console.debug(`[Player] getMoveAsync called for ${this.name} mark=${this.mark} hasAsync=${!!this.asyncMoveProvider} hasSync=${!!this.moveProvider}`);
      if (this.asyncMoveProvider) return await this.asyncMoveProvider(board, this.mark);
      // fallback to sync provider wrapped in Promise
      if (this.moveProvider) return Promise.resolve(this.moveProvider(board, this.mark));
      return null;
    } catch (err) {
      console.error('AsyncMoveProvider error', err);
      return null;
    }
  }
}