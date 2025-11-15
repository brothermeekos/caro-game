import { Board } from './board';
import { Player } from './player';
import { CellState, GameState, Position, BoardConfig } from '../types';
import { checkWin, isValidMove } from '../utils/validator';

/**
 * Main game engine that orchestrates the game flow
 */
export class GameEngine {
  private board: Board;
  private players: [Player, Player];
  private currentPlayerIndex: number;
  private gameState: GameState;
  private config: BoardConfig;
  private moveHistory: Position[];

  constructor(
    player1: string | Player = 'Player 1',
    player2: string | Player = 'Player 2',
    boardSize: number = 15,
    requireOpenEnd: boolean = true
  ) {
    this.board = new Board(boardSize);
    // Accept either Player instances or string names. If Player provided, use it directly
    const p1 = (player1 instanceof Player)
      ? player1
      : new Player(player1 as string, CellState.PLAYER_X);
    const p2 = (player2 instanceof Player)
      ? player2
      : new Player(player2 as string, CellState.PLAYER_O);
    this.players = [p1, p2];
    this.currentPlayerIndex = 0;
    this.gameState = GameState.PLAYING;
    this.config = {
      size: boardSize,
      winLength: 5,
      requireOpenEnd
    };
    this.moveHistory = [];
  }

  /**
   * Gets the current player
   */
  getCurrentPlayer(): Player {
    return this.players[this.currentPlayerIndex];
  }

  /**
   * Gets the game state
   */
  getGameState(): GameState {
    return this.gameState;
  }

  /**
   * Gets the board
   */
  getBoard(): Board {
    return this.board;
  }

  /**
   * Gets both players
   */
  getPlayers(): [Player, Player] {
    return this.players;
  }

  /**
   * Gets the move history
   */
  getMoveHistory(): Position[] {
    return [...this.moveHistory];
  }

  /**
   * Makes a move at the specified position
   */
  makeMove(row: number, col: number): boolean {
    // Check if game is still playing
    if (this.gameState !== GameState.PLAYING) {
      console.log('Game is already over!');
      return false;
    }

    // Validate the move
    if (!isValidMove(this.board, row, col)) {
      console.log('Invalid move! Cell is either occupied or out of bounds.');
      return false;
    }

    // Place the move
    const currentPlayer = this.getCurrentPlayer();
    const success = this.board.placeMove(row, col, currentPlayer.mark);

    if (!success) {
      return false;
    }

    // Add to move history
    this.moveHistory.push({ row, col });

    // Check for win
    if (checkWin(this.board, { row, col }, currentPlayer.mark, 
                 this.config.winLength, this.config.requireOpenEnd)) {
      this.gameState = currentPlayer.mark === CellState.PLAYER_X 
        ? GameState.PLAYER_X_WON 
        : GameState.PLAYER_O_WON;
      return true;
    }

    // Check for draw
    if (this.board.isFull()) {
      this.gameState = GameState.DRAW;
      return true;
    }

    // Switch player
    this.switchPlayer();
    return true;
  }

  /**
   * Switches to the next player
   */
  private switchPlayer(): void {
    this.currentPlayerIndex = (this.currentPlayerIndex + 1) % 2;
  }

  /**
   * Resets the game
   */
  reset(): void {
    this.board.reset();
    this.currentPlayerIndex = 0;
    this.gameState = GameState.PLAYING;
    this.moveHistory = [];
  }

  /**
   * Checks if the game is over
   */
  isGameOver(): boolean {
    return this.gameState !== GameState.PLAYING;
  }

  /**
   * Gets the winner
   */
  getWinner(): Player | null {
    if (this.gameState === GameState.PLAYER_X_WON) {
      return this.players[0];
    } else if (this.gameState === GameState.PLAYER_O_WON) {
      return this.players[1];
    }
    return null;
  }

  /**
   * Displays the current game status
   */
  displayStatus(): void {
    this.board.display();
    
    if (this.gameState === GameState.PLAYING) {
      console.log(`Current player: ${this.getCurrentPlayer()}`);
    } else if (this.gameState === GameState.DRAW) {
      console.log('Game ended in a DRAW!');
    } else {
      const winner = this.getWinner();
      console.log(`🎉 ${winner} WINS! 🎉`);
    }
    
    console.log(`Moves played: ${this.moveHistory.length}`);
    if (this.config.requireOpenEnd) {
      console.log('Vietnamese Caro rules: Win requires open end');
    }
  }
}
 