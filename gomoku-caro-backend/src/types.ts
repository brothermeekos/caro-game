/**
 * Type definitions for multiplayer game
 */
 
export enum PlayerRole {
  PLAYER_1 = 'PLAYER_1',
  PLAYER_2 = 'PLAYER_2',
  SPECTATOR = 'SPECTATOR'
}
 
export interface Player {
  id: string;
  name: string;
  role: PlayerRole;
  socketId: string;
}
 
export interface GameMove {
  row: number;
  col: number;
  playerId: string;
  timestamp: number;
}
 
export interface GameRoom {
  id: string;
  name: string;
  hostId: string;
  players: Player[];
  boardSize: number;
  requireOpenEnd: boolean;
  status: GameStatus;
  moves: GameMove[];
  createdAt: number;
  player1TimeRemaining?: number; // Chess clock time in seconds
  player2TimeRemaining?: number; // Chess clock time in seconds
  lastMoveTime?: number; // Timestamp of last move for chess clock
  chessClockTimer?: NodeJS.Timeout;
}
 
export enum GameStatus {
  WAITING = 'WAITING',
  IN_PROGRESS = 'IN_PROGRESS',
  FINISHED = 'FINISHED'
}
 
export interface CreateGameRequest {
  playerName: string;
  gameName: string;
  boardSize?: number;
}
 
export interface JoinGameRequest {
  gameId: string;
  playerName: string;
}