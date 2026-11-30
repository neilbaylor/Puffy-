/**
 * The complete control set for one player. This is deliberately tiny and
 * "held-state only" (no edge events) so it can be packed into a few bits and
 * sent over the network later for online co-op.
 */
export interface InputState {
  left: boolean;
  right: boolean;
  run: boolean;
  jump: boolean;
  fire: boolean;
  /** Throw a bomb (online battles, when you've picked some up). */
  bomb?: boolean;
}

export const emptyInput = (): InputState => ({
  left: false,
  right: false,
  run: false,
  jump: false,
  fire: false,
});

export type DeviceKind = 'touch' | 'keyboard' | 'gamepad';

/** Anything that can drive a player: a keyboard layout, a gamepad, touch controls, (later) a network peer. */
export interface InputSource {
  readonly id: string;
  readonly kind: DeviceKind;
  readonly label: string;
  /** Short human readable control hint, shown in the lobby. */
  readonly hint: string;
  poll(): InputState;
  /** Whether the device is currently present (gamepads can disconnect). */
  connected(): boolean;
}
