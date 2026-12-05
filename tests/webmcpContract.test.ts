import { describe, expect, it } from "vitest";
import { applyMove, createBoard, type Board } from "../src/game/engine";
import { createRulesGame, playRulesMove, projectRulesGame } from "../src/game/enhanced";
import type { MatchPlayer, MatchSnapshot } from "../src/game/protocol";
import { ALL_SQUARES, indexToSquare, parseSquare, squareToIndex, type Square } from "../src/webmcp/square";
import { deriveTrigger, projectCpu, projectRoom, type OthelloPayload, type Projection } from "../src/webmcp/state";
import { CREATE_ROOM_TOOL, GET_STATE_TOOL, START_GAME_TOOL, placePieceTool, toolResult, validatePlacement } from "../src/webmcp/tools";

const ORIGIN = "https://othello.example";
const TOKEN = "f".repeat(64);

function cpu(overrides: { started?: boolean; finished?: boolean; board?: Board; turn?: 1 | 2 | null; passed?: 1 | 2 | null; id?: string } = {}): Projection {
  return projectCpu({
    id: overrides.id ?? "game-1",
    started: overrides.started ?? true,
    finished: overrides.finished ?? false,
    rules: { mode: "classic", board: overrides.board ?? createBoard(), turn: overrides.turn === undefined ? 1 : overrides.turn, passed: overrides.passed ?? null, effects: [] },
  });
}

function seat(id: string, color: 1 | 2, connected = true): MatchPlayer {
  return { id, name: id, styleId: "classic", color, connected, ready: true, wantsRematch: false, disconnectedAt: connected ? null : 1 };
}

function snapshot(overrides: Partial<MatchSnapshot> = {}): MatchSnapshot {
  const game = createRulesGame("classic");
  const turn = overrides.turn === undefined ? 1 : overrides.turn;
  return {
    roomCode: "ABC234", matchId: "match-1", revision: 3, mode: "classic", hostId: "host",
    rules: { ...projectRulesGame(game), turn }, board: game.board, turn,
    players: [seat("host", 1), seat("viewer", 2)], phase: "playing", result: null, lastMove: null,
    passed: null, moveCount: 0, startedAt: 1, endedAt: null, updatedAt: 1, serverTime: 1,
    ...overrides,
  };
}

function room(snap: MatchSnapshot | null, playerId = "host", lost = false, code: string | null = "ABC234"): Projection {
  return projectRoom({ code, snapshot: snap, playerId, lost, origin: ORIGIN });
}

describe("square codec", () => {
  it("maps column letters to engine columns and row numbers to engine rows", () => {
    expect(squareToIndex("A1")).toBe(0);
    expect(squareToIndex("H1")).toBe(7);
    expect(squareToIndex("A2")).toBe(8);
    expect(squareToIndex("H8")).toBe(63);
    expect(indexToSquare(27)).toBe("D4");
    for (let index = 0; index < 64; index++) expect(squareToIndex(indexToSquare(index))).toBe(index);
  });

  it("parses only uppercase A-H with rows 1-8", () => {
    expect(parseSquare("E6")).toBe("E6");
    for (const bad of ["e6", "I1", "A0", "A9", "A10", " A1", "", 5, null, undefined]) expect(parseSquare(bad)).toBeNull();
  });

  it("lists all 64 squares in index order for the static enum", () => {
    expect(ALL_SQUARES).toHaveLength(64);
    expect(ALL_SQUARES[0]).toBe("A1");
    expect(ALL_SQUARES[63]).toBe("H8");
    expect(new Set(ALL_SQUARES).size).toBe(64);
  });
});

describe("state projection", () => {
  it("encodes the board as 64 row-major B/W/. characters with the standard opening", () => {
    const { board } = cpu().payload;
    expect(board).toMatch(/^[BW.]{64}$/);
    expect(board[squareToIndex("D4")]).toBe("W");
    expect(board[squareToIndex("E5")]).toBe("W");
    expect(board[squareToIndex("E4")]).toBe("B");
    expect(board[squareToIndex("D5")]).toBe("B");
    expect(board.replace(/\./g, "")).toHaveLength(4);
  });

  it("projects an unstarted CPU game as idle with no turn or moves", () => {
    expect(cpu({ started: false }).payload).toEqual({
      board: cpu().payload.board, score: { black: 2, white: 2 }, myColor: "black", currentTurn: null,
      isMyTurn: false, legalMoves: [], status: "idle", room: { mode: "cpu", code: null, joinUrl: null, state: "none" },
    });
  });

  it("gives black its legal moves sorted by index on its turn", () => {
    const { payload, gameKey } = cpu();
    expect(payload).toMatchObject({ status: "playing", currentTurn: "black", isMyTurn: true, legalMoves: ["D3", "C4", "F5", "E6"] });
    expect(gameKey).toBe("cpu:game-1");
  });

  it("hides legal moves during the CPU turn and after the game ends", () => {
    const board = applyMove(createBoard(), squareToIndex("D3"), 1);
    expect(cpu({ board, turn: 2 }).payload).toMatchObject({ currentTurn: "white", isMyTurn: false, legalMoves: [], status: "playing", score: { black: 4, white: 1 } });
    expect(cpu({ finished: true, turn: null }).payload).toMatchObject({ status: "finished", currentTurn: null, isMyTurn: false, legalMoves: [] });
  });

  it("reports a pass after a forced pass, and when it is my turn with no legal move", () => {
    expect(cpu({ passed: 2 }).payload).toMatchObject({ status: "pass", isMyTurn: true });
    const stuck = Array<number>(64).fill(0);
    stuck[0] = 1;
    expect(cpu({ board: stuck }).payload).toMatchObject({ status: "pass", isMyTurn: true, legalMoves: [] });
  });

  it("derives the room state from seats, relative to my seat", () => {
    expect(room(snapshot({ phase: "waiting", turn: null, startedAt: null, players: [seat("host", 1)] })).payload).toMatchObject({ room: { state: "waiting" }, status: "idle", myColor: "black", currentTurn: null });
    expect(room(snapshot({ phase: "waiting", turn: null, startedAt: null })).payload).toMatchObject({ room: { state: "waiting" }, status: "idle" });
    expect(room(snapshot()).payload).toMatchObject({ room: { state: "playing" }, status: "playing", isMyTurn: true, legalMoves: ["D3", "C4", "F5", "E6"] });
    expect(room(snapshot(), "viewer").payload).toMatchObject({ myColor: "white", currentTurn: "black", isMyTurn: false, legalMoves: [] });
    expect(room(snapshot({ players: [seat("host", 1), seat("viewer", 2, false)] })).payload).toMatchObject({ room: { state: "opponent_left" }, isMyTurn: false, legalMoves: [], status: "playing" });
  });

  it("ends the room when the match finishes or the room is lost", () => {
    const finished = snapshot({ phase: "finished", turn: null, result: { winner: 1, reason: "complete" }, endedAt: 2 });
    expect(room(finished).payload).toMatchObject({ room: { state: "ended" }, status: "finished", currentTurn: null });
    expect(room(snapshot(), "host", true).payload).toMatchObject({ room: { state: "ended" }, status: "finished", isMyTurn: false });
    expect(room(null, "host", true).payload).toMatchObject({ room: { state: "ended", code: "ABC234" }, status: "finished" });
  });

  it("publishes a join URL from the origin and code, never the seat token", () => {
    const { payload, gameKey } = room(snapshot());
    expect(payload.room.joinUrl).toBe(`${ORIGIN}/?join=ABC234`);
    expect(JSON.stringify(payload)).not.toContain(TOKEN);
    expect(gameKey).toBe("room:match-1");
    expect(room(null, "host", false, null).payload.room).toEqual({ mode: "viewer", code: null, joinUrl: null, state: "waiting" });
  });
});

describe("trigger derivation", () => {
  const waiting = snapshot({ phase: "waiting", turn: null, startedAt: null, players: [seat("host", 1)] });
  const playing = snapshot();
  const gone = snapshot({ players: [seat("host", 1), seat("viewer", 2, false)] });

  it("starts with init and recognizes room transitions", () => {
    expect(deriveTrigger(null, cpu())).toBe("init");
    expect(deriveTrigger(room(null, "host", false, null), room(waiting))).toBe("room_created");
    expect(deriveTrigger(room(playing), room(gone))).toBe("opponent_left");
    expect(deriveTrigger(room(waiting), room(playing))).toBe("opponent_joined");
    expect(deriveTrigger(room(gone), room(playing))).toBe("opponent_joined");
    const seatedNotReady = snapshot({ phase: "waiting", turn: null, startedAt: null });
    expect(deriveTrigger(room(seatedNotReady), room(playing))).toBe("opponent_joined");
    expect(room(playing).payload).toMatchObject({ status: "playing", isMyTurn: true });
    expect(deriveTrigger(room(gone), room(waiting))).toBe("opponent_left");
    expect(deriveTrigger(room(playing), room(waiting))).toBe("opponent_left");
  });

  it("reports game over when the status finishes or the room ends", () => {
    expect(deriveTrigger(cpu(), cpu({ finished: true, turn: null }))).toBe("game_over");
    expect(deriveTrigger(room(waiting), room(waiting, "host", true))).toBe("game_over");
  });

  it("uses init for a new game key, pass for a pass, and move otherwise", () => {
    expect(deriveTrigger(cpu({ id: "a" }), cpu({ id: "b" }))).toBe("init");
    expect(deriveTrigger(room(playing), cpu())).toBe("init");
    const afterBlack = applyMove(createBoard(), squareToIndex("D3"), 1);
    expect(deriveTrigger(cpu(), cpu({ board: afterBlack, turn: 2 }))).toBe("move");
    expect(deriveTrigger(cpu({ board: afterBlack, turn: 2 }), cpu({ passed: 2 }))).toBe("pass");
    expect(deriveTrigger(cpu({ passed: 2 }), cpu({ board: afterBlack, passed: 2 }))).toBe("pass");
  });
});

describe("tool schemas", () => {
  const empty = { type: "object", properties: {}, additionalProperties: false };

  it("declares input-free get_state, start_game, and create_room tools", () => {
    expect(GET_STATE_TOOL).toMatchObject({ name: "get_state", inputSchema: empty, annotations: { readOnlyHint: true } });
    expect(START_GAME_TOOL).toMatchObject({ name: "start_game", inputSchema: empty });
    expect(CREATE_ROOM_TOOL).toMatchObject({ name: "create_room", inputSchema: empty });
  });

  it("requires one enumerated square for place_piece", () => {
    expect(placePieceTool(["D3", "C4"]).inputSchema).toEqual({
      type: "object",
      properties: { square: { type: "string", enum: ["D3", "C4"], description: expect.any(String) } },
      required: ["square"],
      additionalProperties: false,
    });
    expect((placePieceTool(ALL_SQUARES).inputSchema.properties.square as { enum: Square[] }).enum).toHaveLength(64);
  });

  it("wraps payloads as MCP text plus structured content", () => {
    expect(toolResult({ a: 1 })).toEqual({ content: [{ type: "text", text: '{"a":1}' }], structuredContent: { a: 1 } });
    expect(toolResult({ code: "x" }, true).isError).toBe(true);
  });
});

describe("placement validation", () => {
  const myTurn = cpu().payload;
  const code = (state: OthelloPayload, input: unknown) => {
    const result = validatePlacement(state, input);
    return result.ok ? "ok" : result.code;
  };

  it("accepts a legal square and returns its engine index", () => {
    expect(validatePlacement(myTurn, { square: "F5" })).toEqual({ ok: true, square: "F5", index: 37 });
  });

  it("rejects in the documented order", () => {
    expect(code(myTurn, { square: "Z9" })).toBe("invalid_square");
    expect(code(myTurn, {})).toBe("invalid_square");
    expect(code(myTurn, null)).toBe("invalid_square");
    expect(code(cpu({ started: false }).payload, { square: "Z9" })).toBe("invalid_square");
    expect(code(cpu({ started: false }).payload, { square: "D3" })).toBe("not_started");
    expect(code(cpu({ finished: true, turn: null }).payload, { square: "D3" })).toBe("game_over");
    expect(code({ ...myTurn, room: { mode: "viewer", code: "ABC234", joinUrl: null, state: "waiting" } }, { square: "D3" })).toBe("room_waiting");
    expect(code(room(snapshot({ phase: "waiting", players: [seat("host", 1)] })).payload, { square: "D3" })).toBe("room_waiting");
    expect(code(room(snapshot({ players: [seat("host", 1), seat("viewer", 2, false)] })).payload, { square: "D3" })).toBe("opponent_left");
    expect(code(room(snapshot(), "viewer").payload, { square: "D3" })).toBe("not_your_turn");
    const stuck = Array<number>(64).fill(0);
    stuck[0] = 1;
    expect(code(cpu({ board: stuck }).payload, { square: "B2" })).toBe("pass");
    expect(code(myTurn, { square: "A1" })).toBe("illegal_move");
  });

  it("checks the live state rather than trusting the registered enum", () => {
    const afterBlack = playRulesMove(createRulesGame("classic"), squareToIndex("D3"));
    const whiteToMove = cpu({ board: afterBlack.board, turn: 2 }).payload;
    expect(code(whiteToMove, { square: "C3" })).toBe("not_your_turn");
  });
});
