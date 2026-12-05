import type { OthelloPayload } from "./state";
import { parseSquare, squareToIndex, type NonEmptySquares, type Square } from "./square";

export interface ObjectSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties: false;
}
export interface ToolSpec {
  name: "get_state" | "start_game" | "create_room" | "place_piece";
  description: string;
  inputSchema: ObjectSchema;
  annotations?: { readOnlyHint?: boolean };
}

const NO_INPUT: ObjectSchema = { type: "object", properties: {}, additionalProperties: false };

export const GET_STATE_TOOL: ToolSpec = {
  name: "get_state",
  description: "Return the current Othello state: 64-char board (row-major A1..H8, B/W/.), score, your color, whose turn, your legal moves, game status, and room.",
  inputSchema: NO_INPUT,
  annotations: { readOnlyHint: true },
};
export const START_GAME_TOOL: ToolSpec = {
  name: "start_game",
  description: "Leave any room and start a fresh Classic game against the CPU. You play black and move first. Returns the new state.",
  inputSchema: NO_INPUT,
};
export const CREATE_ROOM_TOOL: ToolSpec = {
  name: "create_room",
  description: "Create a Viewer Match room for exactly one viewer, or return the live room you are already in. Returns the Room Code, the public join URL, a private resume URL for this host, and the state.",
  inputSchema: NO_INPUT,
};

/** The enum is non-empty by type: an empty enum must never be registered. */
export function placePieceTool(squares: NonEmptySquares): ToolSpec {
  return {
    name: "place_piece",
    description: "Place your piece on a legal square (column A-H, row 1-8). Resolves after the board shows the move and returns the new state.",
    inputSchema: {
      type: "object",
      properties: { square: { type: "string", enum: [...squares], description: "Target square such as D3." } },
      required: ["square"],
      additionalProperties: false,
    },
  };
}

export type PlacementRejection = "invalid_square" | "not_started" | "game_over" | "room_waiting" | "opponent_left" | "not_your_turn" | "pass" | "illegal_move";
export type Placement =
  | { ok: true; square: Square; index: number }
  | { ok: false; code: PlacementRejection; message: string };

const reject = (code: PlacementRejection, message: string): Placement => ({ ok: false, code, message });

/** The browser does not enforce the enum, so every call is checked here against live state. */
export function validatePlacement(state: OthelloPayload, input: unknown): Placement {
  const raw = input !== null && typeof input === "object" ? (input as { square?: unknown }).square : undefined;
  const square = parseSquare(raw);
  if (!square) return reject("invalid_square", "square must match ^[A-H][1-8]$, for example D3.");
  if (state.room.state === "waiting") return reject("room_waiting", "The room is waiting for a viewer to join.");
  if (state.room.state === "opponent_left") return reject("opponent_left", "Your opponent disconnected. The match resumes if they return.");
  if (state.status === "idle") return reject("not_started", "No game is running. Call start_game or wait for the room match to start.");
  if (state.status === "finished") return reject("game_over", "The game is over. Call start_game or create_room to play again.");
  if (!state.isMyTurn) return reject("not_your_turn", "It is your opponent's turn.");
  if (!state.legalMoves.length) return reject("pass", "You have no legal moves and must pass.");
  if (!state.legalMoves.includes(square)) return reject("illegal_move", `${square} is not legal. Legal moves: ${state.legalMoves.join(", ")}.`);
  return { ok: true, square, index: squareToIndex(square) };
}

export interface ToolResult {
  content: [{ type: "text"; text: string }];
  structuredContent: unknown;
  isError?: true;
}

export function toolResult(payload: unknown, isError = false): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError: true as const } : {}),
  };
}
