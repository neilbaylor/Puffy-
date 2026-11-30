/** Who is playing, with which character, on which input device. Passed from the lobby into the game. */
export interface PlayerSlot {
  slot: number; // 0..2
  characterId: string;
  inputId: string;
}

export interface Session {
  players: PlayerSlot[];
}

