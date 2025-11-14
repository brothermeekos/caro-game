import { GameRoom, GameStatus, Player, PlayerRole, GameMove } from '../types.js';
 
/**
 * Manages game rooms and their state
 */
export class GameManager {
  private games: Map<string, GameRoom> = new Map();
  private readonly CHESS_CLOCK_TOTAL_TIME = 300; // 5 minutes in seconds
  // Toggle verbose chess clock debug output
  private readonly DEBUG_CHESS_CLOCK = false;
  private chessClockTimeoutCallbacks: Map<string, (gameId: string, player: 'PLAYER_1' | 'PLAYER_2') => void> = new Map();
  private chessClockTickCallbacks: Map<string, (gameId: string, player1Time: number, player2Time: number, currentPlayer: 'PLAYER_1' | 'PLAYER_2') => void> = new Map();
 
  /**
   * Create a new game room
   */
  createGame(hostId: string, hostSocketId: string, gameName: string, playerName: string, boardSize: number = 30, requireOpenEnd: boolean = true): GameRoom {
    const gameId = this.generateGameId();
   
    const host: Player = {
      id: hostId,
      name: playerName,
      role: PlayerRole.PLAYER_1,
      socketId: hostSocketId
    };
 
    const game: GameRoom = {
      id: gameId,
      name: gameName,
      hostId,
      players: [host],
      boardSize,
      requireOpenEnd,
      status: GameStatus.WAITING,
      moves: [],
      createdAt: Date.now()
    };
 
    this.games.set(gameId, game);
    return game;
  }
 
  /**
   * Join an existing game
   */
  joinGame(gameId: string, playerId: string, playerSocketId: string, playerName: string): GameRoom | null {
    const game = this.games.get(gameId);
   
    if (!game) {
      return null;
    }
 
    if (game.status !== GameStatus.WAITING) {
      throw new Error('Game already started');
    }
 
    if (game.players.length >= 2) {
      throw new Error('Game is full');
    }
 
    const player: Player = {
      id: playerId,
      name: playerName,
      role: PlayerRole.PLAYER_2,
      socketId: playerSocketId
    };
 
    game.players.push(player);
    game.status = GameStatus.IN_PROGRESS;
 
    return game;
  }
 
  /**
   * Add a move to the game
   */
  addMove(gameId: string, playerId: string, row: number, col: number): GameMove | null {
    const game = this.games.get(gameId);
   
    if (!game) {
      return null;
    }
 
    if (game.status !== GameStatus.IN_PROGRESS) {
      throw new Error('Game is not in progress');
    }
 
    const move: GameMove = {
      row,
      col,
      playerId,
      timestamp: Date.now()
    };
 
    game.moves.push(move);
    return move;
  }
 
  /**
   * Get a game by ID
   */
  getGame(gameId: string): GameRoom | null {
    return this.games.get(gameId) || null;
  }
 
  /**
   * Get all waiting games
   */
  getWaitingGames(): GameRoom[] {
    return Array.from(this.games.values())
      .filter(game => game.status === GameStatus.WAITING);
  }
 
  /**
   * Get all games
   */
  getAllGames(): GameRoom[] {
    return Array.from(this.games.values());
  }
 
  /**
   * Remove a player from a game
   */
  removePlayer(gameId: string, playerId: string): void {
    const game = this.games.get(gameId);
   
    if (!game) {
      return;
    }
 
    game.players = game.players.filter(p => p.id !== playerId);
 
    // If host left or no players, delete the game
    if (game.hostId === playerId || game.players.length === 0) {
      this.games.delete(gameId);
    } else if (game.status === GameStatus.IN_PROGRESS) {
      // If game was in progress, mark as finished
      game.status = GameStatus.FINISHED;
    }
  }
 
  /**
   * End a game and return game result
   */
  endGame(gameId: string, winnerId?: string): {
    player1Id: string;
    player2Id: string;
    winnerId: string | null;
    player1Name: string;
    player2Name: string;
    moveCount: number;
    duration: number;
  } | null {
    const game = this.games.get(gameId);
    if (!game || game.players.length < 2) {
      return null;
    }
 
    game.status = GameStatus.FINISHED;
   
    const result = {
      player1Id: game.players[0].socketId,  // Use socketId for comparison with winnerId
      player2Id: game.players[1].socketId,  // Use socketId for comparison with winnerId
      winnerId: winnerId || null,
      player1Name: game.players[0].name,
      player2Name: game.players[1].name,
      moveCount: game.moves.length,
      duration: Date.now() - game.createdAt
    };
 
    // Delete finished games after some time
    setTimeout(() => {
      this.games.delete(gameId);
    }, 300000); // Delete after 5 minutes
 
    return result;
  }
 
  /**
   * Get player's current game
   */
  getPlayerGame(playerId: string): GameRoom | null {
    for (const game of this.games.values()) {
      if (game.players.some(p => p.id === playerId)) {
        return game;
      }
    }
    return null;
  }
 
  /**
   * Update socket ID for a player
   */
  updatePlayerSocket(playerId: string, socketId: string): void {
    for (const game of this.games.values()) {
      const player = game.players.find(p => p.id === playerId);
      if (player) {
        player.socketId = socketId;
      }
    }
  }
 
  /**
   * Generate unique game ID
   */
  private generateGameId(): string {
    return `game_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }
 
  /**
   * Set callback for chess clock timeout
   */
  setChessClockTimeoutCallback(callback: (gameId: string, player: 'PLAYER_1' | 'PLAYER_2') => void): void {
    this.chessClockTimeoutCallbacks.set('timeout', callback);
  }
 
  setChessClockTickCallback(callback: (gameId: string, player1Time: number, player2Time: number, currentPlayer: 'PLAYER_1' | 'PLAYER_2') => void): void {
    this.chessClockTickCallbacks.set('tick', callback);
  }
 
  /**
   * Start chess clock when game begins
   */
  startChessClock(gameId: string): void {
    const game = this.games.get(gameId);
    if (!game || game.status !== GameStatus.IN_PROGRESS) return;
 
    // Initialize chess clock times
    game.player1TimeRemaining = this.CHESS_CLOCK_TOTAL_TIME;
    game.player2TimeRemaining = this.CHESS_CLOCK_TOTAL_TIME;
    game.lastMoveTime = Date.now();
 
    // Clear any existing timer
    this.stopChessClock(gameId);
 
    // Start the chess clock interval
  if (this.DEBUG_CHESS_CLOCK) console.debug(`[GameManager] Starting chess clock for game ${gameId} (p1=${game.player1TimeRemaining}s p2=${game.player2TimeRemaining}s)`);
  else console.info(`[GameManager] Chess clock started for game ${gameId}`);
    game.chessClockTimer = setInterval(() => {
      this.updateChessClock(gameId);
    }, 1000); // Update every second
  }
 
  /**
   * Update chess clock (called every second)
   */
  private updateChessClock(gameId: string): void {
    const game = this.games.get(gameId);
    if (!game || game.status !== GameStatus.IN_PROGRESS) {
      this.stopChessClock(gameId);
      return;
    }
 
    // Determine current player (based on move count)
    const currentPlayerIndex = game.moves.length % 2;
   
    if (currentPlayerIndex === 0) {
      game.player1TimeRemaining = (game.player1TimeRemaining || 0) - 1;
      if (this.DEBUG_CHESS_CLOCK && game.player1TimeRemaining % 5 === 0) {
        console.debug(`[GameManager] Tick game=${gameId} current=PLAYER_1 p1=${game.player1TimeRemaining}s p2=${game.player2TimeRemaining}s moves=${game.moves.length}`);
      }
     
      if (game.player1TimeRemaining <= 0) {
        const callback = this.chessClockTimeoutCallbacks.get('timeout');
        if (callback) {
          callback(gameId, 'PLAYER_1');
        }
  if (this.DEBUG_CHESS_CLOCK) console.debug(`[GameManager] PLAYER_1 timeout for game ${gameId}`);
        this.stopChessClock(gameId);
      }
      // Emit tick callback for listeners (server will use this to emit to clients)
      const tickCb = this.chessClockTickCallbacks.get('tick');
      if (tickCb) tickCb(gameId, game.player1TimeRemaining || 0, game.player2TimeRemaining || 0, 'PLAYER_1');
    } else {
      game.player2TimeRemaining = (game.player2TimeRemaining || 0) - 1;
      if (this.DEBUG_CHESS_CLOCK && game.player2TimeRemaining % 5 === 0) {
        console.debug(`[GameManager] Tick game=${gameId} current=PLAYER_2 p1=${game.player1TimeRemaining}s p2=${game.player2TimeRemaining}s moves=${game.moves.length}`);
      }
     
      if (game.player2TimeRemaining <= 0) {
        const callback = this.chessClockTimeoutCallbacks.get('timeout');
        if (callback) {
          callback(gameId, 'PLAYER_2');
        }
  if (this.DEBUG_CHESS_CLOCK) console.debug(`[GameManager] PLAYER_2 timeout for game ${gameId}`);
        this.stopChessClock(gameId);
      }
      // Emit tick callback for listeners
      const tickCb2 = this.chessClockTickCallbacks.get('tick');
      if (tickCb2) tickCb2(gameId, game.player1TimeRemaining || 0, game.player2TimeRemaining || 0, 'PLAYER_2');
    }
  }
 
  /**
   * Stop chess clock for a game
   */
  stopChessClock(gameId: string): void {
    const game = this.games.get(gameId);
    if (game?.chessClockTimer) {
      clearInterval(game.chessClockTimer);
      game.chessClockTimer = undefined;
  if (this.DEBUG_CHESS_CLOCK) console.debug(`[GameManager] Stopped chess clock for game ${gameId}`);
  else console.info(`[GameManager] Chess clock stopped for game ${gameId}`);
    }
  }
 
  /**
   * Get current chess clock times for a game
   */
  getChessClockTimes(gameId: string): { player1Time: number; player2Time: number } | null {
    const game = this.games.get(gameId);
    if (!game) return null;
   
    return {
      player1Time: game.player1TimeRemaining || 0,
      player2Time: game.player2TimeRemaining || 0
    };
  }
}