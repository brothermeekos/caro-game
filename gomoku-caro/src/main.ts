import * as readline from 'readline';

import { GameEngine } from './game/gameEngine';

import { GameState } from './types';



/**

 * CLI interface for the Gomoku/Caro game

 */

class GameCLI {

  private game: GameEngine;

  private rl: readline.Interface;



  constructor() {

    this.rl = readline.createInterface({

      input: process.stdin,

      output: process.stdout

    });

   

    // Initialize game with default settings

    this.game = new GameEngine('Player 1', 'Player 2', 15, true);

  }



  /**

   * Starts the game

   */

  async start(): Promise<void> {

    console.clear();

    console.log('═══════════════════════════════════════════');

    console.log('       🎮  GOMOKU - CARO GAME  🎮         ');

    console.log('═══════════════════════════════════════════');

    console.log('\nWelcome to Gomoku/Caro!');

    console.log('Vietnamese Rules: Get 5 in a row with at least one open end\n');



    const player1Name = await this.askQuestion('Enter Player 1 name (X): ') || 'Player 1';

    const player2Name = await this.askQuestion('Enter Player 2 name (O): ') || 'Player 2';

    const boardSizeStr = await this.askQuestion('Enter board size (default 15): ');

    const boardSize = parseInt(boardSizeStr) || 15;



    // Create new game with custom settings

    this.game = new GameEngine(player1Name, player2Name, boardSize, true);



    console.log('\n✓ Game initialized!');

    console.log('Enter moves as: row col (e.g., "7 7" for center)\n');



    await this.gameLoop();

  }



  /**

   * Main game loop

   */

  private async gameLoop(): Promise<void> {

    while (!this.game.isGameOver()) {

      console.clear();

      this.game.displayStatus();



      const move = await this.askQuestion(

        `${this.game.getCurrentPlayer().name}, enter your move (row col) or 'q' to quit: `

      );



      if (move.toLowerCase() === 'q') {

        console.log('Thanks for playing!');

        this.rl.close();

        return;

      }



      const [rowStr, colStr] = move.trim().split(/\s+/);

      const row = parseInt(rowStr);

      const col = parseInt(colStr);



      if (isNaN(row) || isNaN(col)) {

        console.log('Invalid input! Please enter two numbers separated by space.');

        await this.waitForEnter();

        continue;

      }



      const success = this.game.makeMove(row, col);

     

      if (!success && !this.game.isGameOver()) {

        await this.waitForEnter();

      }

    }



    // Game over - display final state

    console.clear();

    this.game.displayStatus();

    console.log('\n═══════════════════════════════════════════');



    const playAgain = await this.askQuestion('\nPlay again? (y/n): ');

    if (playAgain.toLowerCase() === 'y') {

      this.game.reset();

      await this.gameLoop();

    } else {

      console.log('\nThanks for playing Gomoku/Caro! 👋');

      this.rl.close();

    }

  }



  /**

   * Asks a question and returns the answer

   */

  private askQuestion(question: string): Promise<string> {

    return new Promise((resolve) => {

      this.rl.question(question, (answer) => {

        resolve(answer);

      });

    });

  }



  /**

   * Waits for the user to press Enter

   */

  private async waitForEnter(): Promise<void> {

    await this.askQuestion('Press Enter to continue...');

  }

}



// Start the game

const cli = new GameCLI();

cli.start().catch((error) => {

  console.error('An error occurred:', error);

  process.exit(1);

});

