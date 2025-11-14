import { GameEngine } from '../game/gameEngine';
import { CellState, GameState } from '../types';
import { IntermediateBot } from '../game/bot/IntermediateBot';
import { Player } from '../game/player';
import '../styles/main.css';
 
/**
 * Web UI for the Gomoku/Caro game
 */
export class GameUI {
  private game: GameEngine;
  private boardElement: HTMLElement | null = null;
  private messageElement: HTMLElement | null = null;
  private currentPlayerElement: HTMLElement | null = null;
  private statsElement: HTMLElement | null = null;
  private vietnameseRulesCheckbox: HTMLInputElement | null = null;
  private isBotThinking: boolean = false;
  private isLocalPlay: boolean = false;
 
  constructor(containerSelector: string = '#app', options?: { startLocalBot?: boolean }) {
    const container = document.querySelector(containerSelector);
    if (!container) {
      throw new Error(`Container ${containerSelector} not found`);
    }
 
    this.createUI(container as HTMLElement);
    this.game = new GameEngine('Player', 'Bot', 15, true);
    this.render();
 
    // If caller requested starting a local bot immediately, do so now
    if (options && options.startLocalBot) {
      // small timeout to ensure UI elements are ready
      setTimeout(() => this.startLocalBotGame(), 20);
    }
  }
 
  /**
   * Creates the UI structure
   */
  private createUI(container: HTMLElement): void {
    container.innerHTML = `
      <div class="container">
        <div class="side-panel">
          <div>
            <h1>🎮 Caro</h1>
            <p class="subtitle">Local Game</p>
          </div>
 
          <div class="game-info">
            <div class="player-info">
              <span class="player-x">Player (🞩)</span>
            </div>
            <div class="player-info current-player" id="currentPlayer">
              Current: 🞩
            </div>
            <div class="player-info">
              <span class="player-o">Bot (🞅)</span>
            </div>
          </div>
 
          <div class="stats" id="stats">
            Moves: 0
          </div>
 
          <div class="controls">
            <button class="reset-btn" id="resetBtn">New Game</button>
          </div>
 
          <div class="controls">
            <button class="exit-btn" id="exitLocalPlayBtn">Exit local play</button>
          </div>
 
          <div class="message" id="message"></div>
        </div>
 
        <div class="board-area">
          <div class="board-container">
            <div class="board" id="board"></div>
          </div>
        </div>
      </div>
    `;
 
    // Store references
    this.boardElement = document.getElementById('board');
    this.messageElement = document.getElementById('message');
    this.currentPlayerElement = document.getElementById('currentPlayer');
    this.statsElement = document.getElementById('stats');
    this.vietnameseRulesCheckbox = document.getElementById('vietnameseRules') as HTMLInputElement;
 
    // Add event listeners
    document.getElementById('resetBtn')?.addEventListener('click', () => this.resetGame());
    document.getElementById('exitLocalPlayBtn')?.addEventListener('click', () => window.location.reload());
    this.vietnameseRulesCheckbox?.addEventListener('change', () => this.resetGame());
  }
 
  /**
   * Renders the game board
   */
  private render(): void {
    if (!this.boardElement) return;
 
    const boardSize = this.game.getBoard().getSize();
   
    // Calculate optimal cell size to fit screen (accounting for side panel)
    const maxBoardHeight = window.innerHeight - 40; // Small padding
    const maxBoardWidth = window.innerWidth - 320; // Side panel (280px) + padding
    const maxCellSize = Math.floor(Math.min(maxBoardHeight, maxBoardWidth) / boardSize);
    const cellSize = Math.max(18, Math.min(maxCellSize, 30)); // Between 18px and 30px
   
    this.boardElement.style.gridTemplateColumns = `repeat(${boardSize}, ${cellSize}px)`;
    this.boardElement.style.gridTemplateRows = `repeat(${boardSize}, ${cellSize}px)`;
    this.boardElement.innerHTML = '';
 
    const grid = this.game.getBoard().getGrid();
 
    for (let row = 0; row < boardSize; row++) {
      for (let col = 0; col < boardSize; col++) {
        const cell = document.createElement('button');
        cell.className = 'cell';
        cell.dataset.row = row.toString();
        cell.dataset.col = col.toString();
 
        const cellValue = grid[row][col];
        if (cellValue !== CellState.EMPTY) {
          cell.textContent = cellValue === CellState.PLAYER_X ? '🞩' : '🞅';
          cell.classList.add('occupied');
          cell.classList.add(cellValue === CellState.PLAYER_X ? 'mark-x' : 'mark-o');
        }
 
        cell.addEventListener('click', () => this.handleCellClick(row, col));
        this.boardElement!.appendChild(cell);
      }
    }
 
    this.updateStatus();
  }
 
  /**
   * Handles cell click
   */
  private handleCellClick(row: number, col: number): void {
    if (this.game.isGameOver()) {
      return;
    }
 
    // Prevent user interaction while bot is calculating
    if (this.isBotThinking) return;
 
    const success = this.game.makeMove(row, col);
    if (success) {
      this.render();
     
      // Highlight winning row if game is won
      if (this.game.isGameOver() && this.game.getWinner()) {
        this.highlightWinningRow(row, col);
        // Log moves for analysis
        setTimeout(() => this.logMatchMoves(this.game.getWinner()?.name), 10);
      }
      // After human move, schedule AI to act so the browser can paint the player's move first
      setTimeout(() => this.performAIMoveIfNeeded(), 0);
    }
  }
 
  /**
   * Highlights the winning row
   */
  private highlightWinningRow(lastRow: number, lastCol: number): void {
    const currentPlayer = this.game.getWinner();
    if (!currentPlayer) return;
 
    const board = this.game.getBoard();
    const directions = [
      { rowDelta: 0, colDelta: 1 },   // Horizontal
      { rowDelta: 1, colDelta: 0 },   // Vertical
      { rowDelta: 1, colDelta: 1 },   // Diagonal \
      { rowDelta: 1, colDelta: -1 }   // Diagonal /
    ];
 
    for (const direction of directions) {
      const winningCells: { row: number; col: number }[] = [{ row: lastRow, col: lastCol }];
     
      // Check positive direction
      let r = lastRow + direction.rowDelta;
      let c = lastCol + direction.colDelta;
      while (board.isValidPosition(r, c) && board.getCell(r, c) === currentPlayer.mark) {
        winningCells.push({ row: r, col: c });
        r += direction.rowDelta;
        c += direction.colDelta;
      }
 
      // Check negative direction
      r = lastRow - direction.rowDelta;
      c = lastCol - direction.colDelta;
      while (board.isValidPosition(r, c) && board.getCell(r, c) === currentPlayer.mark) {
        winningCells.unshift({ row: r, col: c });
        r -= direction.rowDelta;
        c -= direction.colDelta;
      }
 
      // If we found 5 or more in a row, highlight them
      if (winningCells.length >= 5) {
        winningCells.forEach(pos => {
          const cell = document.querySelector(`[data-row="${pos.row}"][data-col="${pos.col}"]`);
          cell?.classList.add('winning');
        });
        break;
      }
    }
  }
    /**
   * Highlights threats (4 in a row) for both players
   */
  private highlightThreats(): void {
    const board = this.game.getBoard();
    const boardSize = board.getSize();
    const directions = [
      { rowDelta: 0, colDelta: 1 },   // Horizontal
      { rowDelta: 1, colDelta: 0 },   // Vertical
      { rowDelta: 1, colDelta: 1 },   // Diagonal \
      { rowDelta: 1, colDelta: -1 }   // Diagonal /
    ];
 
    // Remove all existing threat highlights
    document.querySelectorAll('.cell.threat').forEach(cell => {
      cell.classList.remove('threat');
    });
 
    // Check for threats from all positions
    for (let row = 0; row < boardSize; row++) {
      for (let col = 0; col < boardSize; col++) {
        const cellValue = board.getCell(row, col);
        if (cellValue === CellState.EMPTY) continue;
 
        // Check each direction for this cell
        for (const direction of directions) {
          const threateningCells: { row: number; col: number }[] = [{ row, col }];
         
          // Check positive direction
          let r = row + direction.rowDelta;
          let c = col + direction.colDelta;
          while (board.isValidPosition(r, c) && board.getCell(r, c) === cellValue) {
            threateningCells.push({ row: r, col: c });
            r += direction.rowDelta;
            c += direction.colDelta;
          }
 
          // Check negative direction
          r = row - direction.rowDelta;
          c = col - direction.colDelta;
          while (board.isValidPosition(r, c) && board.getCell(r, c) === cellValue) {
            threateningCells.unshift({ row: r, col: c });
            r -= direction.rowDelta;
            c -= direction.colDelta;
          }
 
          // If we found exactly 4 in a row, highlight them as a threat
          if (threateningCells.length === 4) {
            threateningCells.forEach(pos => {
              const cell = document.querySelector(`[data-row="${pos.row}"][data-col="${pos.col}"]`);
              cell?.classList.add('threat');
            });
          }
        }
      }
    }
  }
 
  /**
   * Updates game status display
   */
  private updateStatus(): void {
    const currentPlayer = this.game.getCurrentPlayer();
    const gameState = this.game.getGameState();
    const moveCount = this.game.getMoveHistory().length;
 
    // Update current player
    if (this.currentPlayerElement) {
      const symbol = currentPlayer.mark === CellState.PLAYER_X ? '🞩' : '🞅';
      this.currentPlayerElement.textContent = `Current: ${symbol}`;
    }
 
    // Update stats
    if (this.statsElement) {
      this.statsElement.textContent = `Moves: ${moveCount}`;
    }
 
    // Update message
    if (this.messageElement) {
      this.messageElement.className = 'message';
     
      if (gameState === GameState.PLAYER_X_WON || gameState === GameState.PLAYER_O_WON) {
        const winner = this.game.getWinner();
        this.messageElement.textContent = `🎉 ${winner?.name} (${winner?.mark}) wins! 🎉`;
        this.messageElement.classList.add('show', 'win');
      } else if (gameState === GameState.DRAW) {
        this.messageElement.textContent = 'Game ended in a draw!';
        this.messageElement.classList.add('show', 'draw');
      }
    }
  }
 
  /**
   * Resets the game
   */
  private resetGame(): void {
    const requireOpenEnd = this.vietnameseRulesCheckbox?.checked ?? true;
    const boardSize = this.game.getBoard().getSize();
    if (this.isLocalPlay) {
      // recreate local human vs bot
      const bot = new IntermediateBot(boardSize, { searchDepth: 4, timeLimitMs: 2000, requireOpenEnd });
      const asyncProvider = bot.makeAsyncMoveProvider();
      const botPlayer = new Player('Bot', CellState.PLAYER_O, undefined, asyncProvider);
      const humanPlayer = new Player('You', CellState.PLAYER_X);
      this.game = new GameEngine(humanPlayer, botPlayer, boardSize, requireOpenEnd);
      this.render();
      this.setLocalMode(true);
      setTimeout(() => this.performAIMoveIfNeeded(), 0);
    } else {
      this.game = new GameEngine('Player 1', 'Player 2', boardSize, requireOpenEnd);
      this.render();
      this.setLocalMode(false);
    }
  }
 
  // Format and log the match moves after a game ends
  private async logMatchMoves(message: string | undefined): Promise<void> {
    this.showToast(`${message} Win!`);
    try {
      const moves = this.game.getMoveHistory();
      if (!moves || moves.length === 0) return;
 
      // Format as simple move list: plyIndex. r,c (X/O)
      const players = this.game.getPlayers();
      const lines: string[] = [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const ply = i + 1;
        const mark = (i % 2 === 0) ? players[0].mark : players[1].mark;
        lines.push(`${ply}. ${m.row},${m.col} (${mark})`);
      }
 
      const text = `Match moves (${new Date().toISOString()}):\n` + lines.join(';');
      console.info(text);
   
    } catch (err) {
      console.error('Failed to log match moves', err);
    }
  }
 
  private showToast(message: string) {
    if (!this.messageElement) return;
    this.messageElement.textContent = message;
    this.messageElement.classList.add('show');
    setTimeout(() => {
      if (this.messageElement) {
        this.messageElement.classList.remove('show');
      }
    }, 2500);
  }
 
  // Start a local game against the built-in bot (local practice)
  private startLocalBotGame(): void {
    const requireOpenEnd = this.vietnameseRulesCheckbox?.checked ?? true;
    const boardSize = this.game.getBoard().getSize();
    const bot = new IntermediateBot(boardSize, { searchDepth: 4, timeLimitMs: 2000, requireOpenEnd });
    const asyncProvider = bot.makeAsyncMoveProvider();
    const botPlayer = new Player('Bot', CellState.PLAYER_O, undefined, asyncProvider);
    const humanPlayer = new Player('You', CellState.PLAYER_X);
    this.game = new GameEngine(humanPlayer, botPlayer, boardSize, requireOpenEnd);
    this.render();
    this.setLocalMode(true);
    this.isLocalPlay = true;
    // Schedule AI loop to allow initial render/paint
    setTimeout(() => this.performAIMoveIfNeeded(), 0);
  }
 
  private sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
 
  // If current player is a bot (has moveProvider), run its move(s) until it's a human's turn
  private async performAIMoveIfNeeded(): Promise<void> {
    // Guard: don't run multiple concurrent loops
    if (this.isBotThinking) return;
    try {
      while (!this.game.isGameOver()) {
        const current = this.game.getCurrentPlayer();
 
        // Enter thinking state and allow a frame for the player's move to paint
        this.isBotThinking = true;
        if (this.messageElement) {
          this.messageElement.textContent = 'Bot is thinking...';
          this.messageElement.classList.add('show');
        }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
 
        // Now request a move from the bot. Use async provider when available.
        const move = await current.getMoveAsync(this.game.getBoard());
        if (!move) {
          this.isBotThinking = false;
          break; // human's turn
        }
 
        try {
          console.debug(`AI returned move (${move.row},${move.col}) for board size ${this.game.getBoard().getSize()}`);
          const applied = this.game.makeMove(move.row, move.col);
          if (!applied) {
            console.warn(`AI move (${move.row},${move.col}) was rejected by GameEngine — aborting AI loop to avoid freeze`);
            this.isBotThinking = false;
            break;
          }
          if (applied) {
            this.render();
            if (this.game.isGameOver() && this.game.getWinner()) {
              const last = this.game.getMoveHistory().slice(-1)[0];
              if (last) this.highlightWinningRow(last.row, last.col);
              // Log match moves when AI finishes the game
              setTimeout(() => this.logMatchMoves(this.game.getWinner()?.name), 10);
            }
          }
        } catch (err) {
          console.error('AI move failed', err);
        }
 
        // brief pause between moves for UX
        await this.sleep(120);
        this.isBotThinking = false;
        // continue loop in case opponent is also a bot
      }
    } finally {
      this.isBotThinking = false;
      // If the game ended and there's a winner or draw, keep the message visible briefly
      if (this.messageElement) {
        const gameOver = this.game.isGameOver();
        if (!gameOver) {
          this.messageElement.textContent = '';
          this.messageElement.classList.remove('show');
        } else {
          // leave the toast for 2.5s so the player can see the win message
          setTimeout(() => {
            if (this.messageElement) {
              this.messageElement.textContent = '';
              this.messageElement.classList.remove('show');
            }
          }, 2500);
        }
      }
    }
  }
 
  // Toggle UI elements that are online-only when in local bot mode
  private setLocalMode(isLocal: boolean) {
    // Hide network-related controls when playing locally
    const refreshBtn = document.getElementById('refresh-games-btn');
    const onlinePlayers = document.getElementById('online-players');
    const lobbyRight = document.getElementById('lobby-right-panel');
    if (refreshBtn) refreshBtn.style.display = isLocal ? 'none' : '';
    if (onlinePlayers) onlinePlayers.style.display = isLocal ? 'none' : '';
    if (lobbyRight) {
      // leave panel visible but visually indicate local mode
      if (isLocal) lobbyRight.classList.add('local-mode');
      else lobbyRight.classList.remove('local-mode');
    }
  }
}