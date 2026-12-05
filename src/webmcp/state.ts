import { createBoard, getScore, type Board, type Player } from "../game/engine";
import { getRulesLegalMoves, type RulesView } from "../game/enhanced";
import type { MatchSnapshot } from "../game/protocol";
import { indexToSquare, type Square } from "./square";

export type Color = "black" | "white";
export type GameStatus = "idle" | "playing" | "pass" | "finished";
export type RoomState = "none" | "waiting" | "playing" | "opponent_left" | "ended";
export interface RoomView { mode: "cpu" | "viewer"; code: string | null; joinUrl: string | null; state: RoomState }

/** Everything in the push payload except the publish-time fields. */
export interface OthelloPayload {
  board: string;
  score: { black: number; white: number };
  myColor: Color | null;
  currentTurn: Color | null;
  isMyTurn: boolean;
  legalMoves: Square[];
  status: GameStatus;
  room: RoomView;
}
export type OthelloState = { stateVersion: number } & OthelloPayload;
export type Trigger = "init" | "move" | "pass" | "room_created" | "opponent_joined" | "opponent_left" | "game_over";
export type OthelloStateEvent = OthelloState & { observedAtMs: number; trigger: Trigger };

/** gameKey identifies one CPU game or room match. It feeds the trigger and never enters the payload. */
export interface Projection { payload: OthelloPayload; gameKey: string }

type PlayRules = Pick<RulesView, "mode" | "board" | "turn" | "passed" | "effects">;
type Phase = "idle" | "active" | "finished";

const CPU_ROOM: RoomView = { mode: "cpu", code: null, joinUrl: null, state: "none" };
const CELL = [".", "B", "W"] as const;

export const colorOf = (player: Player): Color => (player === 1 ? "black" : "white");
export const boardString = (board: Board): string => board.map((cell) => CELL[cell]).join("");
export const joinUrlFor = (origin: string, code: string): string => `${origin}/?join=${code}`;

function projectPlay(rules: PlayRules, phase: Phase, mine: Player | null, room: RoomView): OthelloPayload {
  const active = phase === "active" && rules.turn !== null;
  const canAct = room.state === "none" || room.state === "playing";
  const isMyTurn = active && canAct && mine !== null && rules.turn === mine;
  const legalMoves = isMyTurn
    ? getRulesLegalMoves(rules, mine).map((move) => move.index).sort((a, b) => a - b).map(indexToSquare)
    : [];
  const status: GameStatus = phase === "idle" ? "idle"
    : !active ? "finished"
    : rules.passed !== null || (isMyTurn && !legalMoves.length) ? "pass"
    : "playing";
  const { black, white } = getScore(rules.board);
  return {
    board: boardString(rules.board),
    score: { black, white },
    myColor: mine === null ? null : colorOf(mine),
    currentTurn: active ? colorOf(rules.turn!) : null,
    isMyTurn,
    legalMoves,
    status,
    room,
  };
}

export interface CpuGameView { id: string; started: boolean; finished: boolean; rules: PlayRules }

/** The human always plays black against the CPU. */
export function projectCpu(game: CpuGameView): Projection {
  const phase: Phase = !game.started ? "idle" : game.finished ? "finished" : "active";
  return { payload: projectPlay(game.rules, phase, 1, CPU_ROOM), gameKey: `cpu:${game.id}` };
}

export interface RoomInput {
  /** The code known before any snapshot arrives (join or resume). Null while creating. */
  code: string | null;
  snapshot: MatchSnapshot | null;
  playerId: string | null;
  /** The room is gone: left, expired, unauthorized, not found, or unreachable. */
  lost: boolean;
  origin: string;
}

const EMPTY_RULES: PlayRules = { mode: "classic", board: createBoard(), turn: null, passed: null, effects: [] };

export function projectRoom({ code: knownCode, snapshot, playerId, lost, origin }: RoomInput): Projection {
  const me = snapshot?.players.find((player) => player.id === playerId) ?? null;
  const opponent = me ? snapshot!.players.find((player) => player.id !== me.id) ?? null : null;
  const code = snapshot?.roomCode ?? knownCode;
  const state: RoomState = lost || snapshot?.phase === "finished" ? "ended"
    : !opponent ? "waiting"
    : !opponent.connected ? "opponent_left"
    : snapshot!.phase === "playing" ? "playing"
    : "waiting";
  const phase: Phase = state === "ended" ? "finished" : snapshot?.phase === "playing" ? "active" : "idle";
  const room: RoomView = { mode: "viewer", code, joinUrl: code ? joinUrlFor(origin, code) : null, state };
  return {
    payload: projectPlay(snapshot?.rules ?? EMPTY_RULES, phase, me?.color ?? null, room),
    gameKey: `room:${snapshot?.matchId ?? code ?? "pending"}`,
  };
}

export function samePayload(a: OthelloPayload, b: OthelloPayload): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** First match wins. */
export function deriveTrigger(prev: Projection | null, next: Projection): Trigger {
  if (!prev) return "init";
  const before = prev.payload;
  const after = next.payload;
  if (after.room.code !== null && after.room.code !== before.room.code) return "room_created";
  if (after.room.state === "opponent_left" && before.room.state !== "opponent_left") return "opponent_left";
  if (after.room.state === "waiting" && (before.room.state === "playing" || before.room.state === "opponent_left")) return "opponent_left";
  if (after.room.state === "playing" && (before.room.state === "waiting" || before.room.state === "opponent_left")) return "opponent_joined";
  if ((after.status === "finished" && before.status !== "finished") || (after.room.state === "ended" && before.room.state !== "ended")) return "game_over";
  if (next.gameKey !== prev.gameKey || (before.status === "idle" && after.status !== "idle")) return "init";
  // A second consecutive pass changes the board while status stays "pass".
  if (after.status === "pass" && (before.status !== "pass" || before.board !== after.board)) return "pass";
  return "move";
}
