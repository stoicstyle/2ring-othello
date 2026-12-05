import { afterEach, describe, expect, it, vi } from "vitest";
import { applyMove, createBoard, getNextTurn, type Board, type Player } from "../src/game/engine";
import { createRulesGame, projectRulesGame } from "../src/game/enhanced";
import type { MatchSnapshot } from "../src/game/protocol";
import {
  STATE_EVENT, STATE_VERSION_KEY, createOthelloBridge, findModelContext, windowDispatcher,
  type BridgeActions, type EnumMode, type WebMcpTool,
} from "../src/webmcp/bridge";
import { projectCpu, projectRoom, type OthelloStateEvent, type Projection } from "../src/webmcp/state";
import type { ToolResult } from "../src/webmcp/tools";

const ORIGIN = "https://othello.example";
const SEAT = "c".repeat(64);

class FakeModelContext {
  active = new Map<string, WebMcpTool>();
  log: string[] = [];
  registerTool(tool: WebMcpTool, { signal }: { signal: AbortSignal }) {
    if (this.active.has(tool.name)) throw new DOMException("Duplicate tool name", "InvalidStateError");
    this.active.set(tool.name, tool);
    this.log.push(`register ${tool.name}`);
    signal.addEventListener("abort", () => {
      if (this.active.get(tool.name) === tool) this.active.delete(tool.name);
      this.log.push(`abort ${tool.name}`);
    });
  }
  enumOf(name = "place_piece") {
    return (this.active.get(name)?.inputSchema.properties.square as { enum: string[] } | undefined)?.enum;
  }
  async call(name: string, input: unknown = {}): Promise<ToolResult> {
    const tool = this.active.get(name);
    if (!tool) throw new Error(`${name} is not registered`);
    return tool.execute(input);
  }
}

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

/** A tiny CPU-mode host: human moves are applied to the board and published. */
class CpuHost {
  id = "game-1";
  board: Board = createBoard();
  turn: Player | null = 1;
  passed: Player | null = null;
  started = true;
  projection(): Projection {
    return projectCpu({ id: this.id, started: this.started, finished: this.started && this.turn === null, rules: { mode: "classic", board: this.board, turn: this.turn, passed: this.passed, effects: [] } });
  }
  play(index: number) {
    this.board = applyMove(this.board, index, this.turn!);
    const next = getNextTurn(this.board, this.turn!);
    this.turn = next.turn;
    this.passed = next.passed;
  }
}

function setup(enumMode: EnumMode = "dynamic", storage = new MemoryStorage(), actions: Partial<BridgeActions> = {}) {
  const context = new FakeModelContext();
  const events: OthelloStateEvent[] = [];
  const host = new CpuHost();
  let clock = 1_000;
  const bridge = createOthelloBridge({
    modelContext: context, storage, enumMode, origin: ORIGIN,
    dispatch: (detail) => events.push(detail),
    now: () => clock++,
    actions: {
      startGame: () => { host.id = `game-${Number(host.id.slice(5)) + 1}`; host.board = createBoard(); host.turn = 1; host.passed = null; host.started = true; bridge.publish(host.projection()); },
      createRoom: () => undefined,
      move: (index) => { host.play(index); queueMicrotask(() => bridge.publish(host.projection())); return true; },
      ...actions,
    },
  });
  return { bridge, context, events, host, storage, publish: () => bridge.publish(host.projection()) };
}

function room(overrides: Partial<MatchSnapshot> | null, lost = false, code: string | null = "ABC234"): Projection {
  if (overrides === null) return projectRoom({ code, snapshot: null, playerId: "host", lost, origin: ORIGIN });
  const game = createRulesGame("classic");
  const snapshot: MatchSnapshot = {
    roomCode: "ABC234", matchId: "match-1", revision: 1, mode: "classic", hostId: "host",
    rules: { ...projectRulesGame(game), turn: null }, board: game.board, turn: null,
    players: [{ id: "host", name: "Host", styleId: "classic", color: 1, connected: true, ready: true, wantsRematch: false, disconnectedAt: null }],
    phase: "waiting", result: null, lastMove: null, passed: null, moveCount: 0, startedAt: null, endedAt: null, updatedAt: 1, serverTime: 1,
    ...overrides,
  };
  return projectRoom({ code, snapshot, playerId: "host", lost, origin: ORIGIN });
}

afterEach(() => vi.useRealTimers());

describe("publishing the push state", () => {
  it("dispatches init first and registers the fixed tools after the first state exists", async () => {
    const { context, events, publish } = setup();
    expect(context.active.size).toBe(0);
    publish();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ stateVersion: 1, trigger: "init", observedAtMs: 1_000, status: "playing" });
    expect([...context.active.keys()].sort()).toEqual(["create_room", "get_state", "place_piece", "start_game"]);
    expect((await context.call("get_state")).structuredContent).toEqual(events[0]);
  });

  it("dispatches only when the payload or game changes, with a strictly increasing version", () => {
    const { bridge, events, host, publish } = setup();
    publish();
    publish();
    expect(events).toHaveLength(1);
    host.play(19);
    publish();
    host.id = "game-2";
    publish();
    host.id = "game-3";
    host.started = false;
    publish();
    expect(events.map((event) => event.trigger)).toEqual(["init", "move", "init", "init"]);
    expect(events.map((event) => event.stateVersion)).toEqual([1, 2, 3, 4]);
    expect(bridge.current()).toBe(events[3]);
  });

  it("keeps increasing the version after a reload and starts the new page with init", () => {
    const storage = new MemoryStorage();
    const first = setup("dynamic", storage);
    first.publish();
    first.host.play(19);
    first.publish();
    first.bridge.dispose();
    expect(storage.getItem(STATE_VERSION_KEY)).toBe("2");
    const reloaded = setup("dynamic", storage);
    reloaded.publish();
    expect(reloaded.events[0]).toMatchObject({ stateVersion: 3, trigger: "init" });
  });

  it("sets the window global and dispatches the state event", () => {
    const target = new EventTarget() as Window & { __2RING_OTHELLO_STATE__?: unknown };
    const received: unknown[] = [];
    target.addEventListener(STATE_EVENT, (event) => received.push((event as CustomEvent).detail));
    const detail = { stateVersion: 7 } as OthelloStateEvent;
    windowDispatcher(target)(detail);
    expect(target.__2RING_OTHELLO_STATE__).toBe(detail);
    expect(received).toEqual([detail]);
  });

  it("finds modelContext on document first, then navigator, and tolerates neither", () => {
    const doc = { modelContext: new FakeModelContext() };
    const nav = { modelContext: new FakeModelContext() };
    expect(findModelContext(doc, nav)).toBe(doc.modelContext);
    expect(findModelContext({}, nav)).toBe(nav.modelContext);
    expect(findModelContext({ modelContext: null }, { modelContext: null })).toBeNull();
    const events: OthelloStateEvent[] = [];
    const bridge = createOthelloBridge({ modelContext: null, storage: null, enumMode: "dynamic", origin: ORIGIN, dispatch: (e) => events.push(e), now: () => 1, actions: { startGame() {}, createRoom() {}, move: () => true } });
    bridge.publish(new CpuHost().projection());
    expect(events).toHaveLength(1);
  });
});

describe("place_piece registration", () => {
  it("registers my legal moves as the enum and drops the tool on the opponent turn", () => {
    const { context, host, publish } = setup();
    publish();
    expect(context.enumOf()).toEqual(["D3", "C4", "F5", "E6"]);
    host.play(19);
    publish();
    expect(context.active.has("place_piece")).toBe(false);
    host.play(18);
    publish();
    expect(context.enumOf()).toEqual(["B3", "C4", "F5", "E6"]);
  });

  it("aborts the previous registration before registering a changed set, and skips an unchanged set", () => {
    const { bridge, context, host, publish } = setup();
    publish();
    const base = host.projection();
    bridge.publish({ ...base, payload: { ...base.payload, room: { ...base.payload.room, joinUrl: "changed" } } });
    expect(context.log.filter((line) => line.endsWith("place_piece"))).toEqual(["register place_piece"]);
    host.board = applyMove(applyMove(host.board, 19, 1), 18, 2);
    publish();
    expect(context.log.filter((line) => line.endsWith("place_piece"))).toEqual(["register place_piece", "abort place_piece", "register place_piece"]);
  });

  it("never registers an empty enum when it is my turn with no legal move", () => {
    const { bridge, context, host } = setup();
    host.board = Array<number>(64).fill(0);
    host.board[0] = 1;
    bridge.publish(host.projection());
    expect(bridge.current()).toMatchObject({ isMyTurn: true, legalMoves: [], status: "pass" });
    expect(context.active.has("place_piece")).toBe(false);
  });

  it("registers all 64 squares once in static mode, on every turn", () => {
    const { context, host, publish } = setup("static");
    publish();
    expect(context.enumOf()).toHaveLength(64);
    host.play(19);
    publish();
    expect(context.enumOf()).toHaveLength(64);
    expect(context.log.filter((line) => line.endsWith("place_piece"))).toEqual(["register place_piece"]);
  });
});

describe("tool execution", () => {
  it("places a legal piece and resolves with the published board", async () => {
    const { context, events, publish } = setup();
    publish();
    const result = await context.call("place_piece", { square: "D3" });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toBe(events[1]);
    expect(events[1]).toMatchObject({ trigger: "move", currentTurn: "white", isMyTurn: false, score: { black: 4, white: 1 } });
    expect(events[1].board[19]).toBe("B");
    expect(JSON.parse(result.content[0].text)).toEqual(events[1]);
  });

  it("rejects an illegal square, an opponent turn, and a pass without moving", async () => {
    const move = vi.fn();
    const { bridge, context, host, publish } = setup("static", new MemoryStorage(), { move });
    publish();
    const illegal = await context.call("place_piece", { square: "B2" });
    expect(illegal.isError).toBe(true);
    expect(illegal.structuredContent).toMatchObject({ code: "illegal_move", message: expect.stringContaining("D3"), state: bridge.current() });
    host.play(19);
    publish();
    expect((await context.call("place_piece", { square: "C3" })).structuredContent).toMatchObject({ code: "not_your_turn" });
    host.board = Array<number>(64).fill(0);
    host.board[0] = 1;
    host.turn = 1;
    publish();
    expect((await context.call("place_piece", { square: "B2" })).structuredContent).toMatchObject({ code: "pass" });
    expect((await context.call("place_piece", { square: "b2" })).structuredContent).toMatchObject({ code: "invalid_square" });
    expect(move).not.toHaveBeenCalled();
  });

  it("reports a server rejection with the server code", async () => {
    let bridgeRef: ReturnType<typeof setup>["bridge"] | null = null;
    const { bridge, context, publish } = setup("dynamic", new MemoryStorage(), { move: () => { queueMicrotask(() => bridgeRef!.reportRejection("not-your-turn")); return true; } });
    bridgeRef = bridge;
    publish();
    const result = await context.call("place_piece", { square: "D3" });
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "server_rejected", serverCode: "not-your-turn" } });
  });

  it("times out when the board never reflects the move", async () => {
    vi.useFakeTimers();
    const { context, publish } = setup("dynamic", new MemoryStorage(), { move: () => true });
    publish();
    const pending = context.call("place_piece", { square: "D3" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await pending).structuredContent).toMatchObject({ code: "timeout" });
  });

  it("fails place_piece at once as not_connected when the room cannot send the move", async () => {
    const { context, publish } = setup("dynamic", new MemoryStorage(), { move: () => false });
    publish();
    const result = await context.call("place_piece", { square: "D3" });
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "not_connected" } });
  });

  it("resolves a Viewer Match move that ends the game, and fails room_ended when the room ends without the move", async () => {
    const seats: MatchSnapshot["players"] = [
      { id: "host", name: "Host", styleId: "classic", color: 1, connected: true, ready: true, wantsRematch: false, disconnectedAt: null },
      { id: "viewer", name: "Viewer", styleId: "panda", color: 2, connected: true, ready: true, wantsRematch: false, disconnectedAt: null },
    ];
    const live = room({ phase: "playing", players: seats, rules: { ...projectRulesGame(createRulesGame("classic")), turn: 1 }, turn: 1 });
    const played = createRulesGame("classic").board.slice();
    played[19] = 1;
    played[27] = 1;
    const finished = room({ phase: "finished", players: seats, board: played, rules: { ...projectRulesGame(createRulesGame("classic")), board: played, turn: null }, turn: null });
    let next: Projection = finished;
    const { bridge, context } = setup("dynamic", new MemoryStorage(), { move: () => { queueMicrotask(() => bridge.publish(next)); return true; } });
    bridge.publish(live);
    const won = await context.call("place_piece", { square: "D3" });
    expect(won.isError).toBeUndefined();
    expect(won.structuredContent).toMatchObject({ status: "finished", room: { state: "ended" }, trigger: "game_over" });
    expect((won.structuredContent as OthelloStateEvent).board[19]).toBe("B");

    next = room({ phase: "playing", players: seats, rules: { ...projectRulesGame(createRulesGame("classic")), turn: 1 }, turn: 1 }, true);
    bridge.publish(live);
    const lostRoom = await context.call("place_piece", { square: "D3" });
    expect(lostRoom).toMatchObject({ isError: true, structuredContent: { code: "room_ended" } });
  });

  it("starts a fresh CPU game and returns its published state", async () => {
    const { context, events, host, publish } = setup();
    publish();
    host.play(19);
    publish();
    const result = await context.call("start_game");
    expect(result.structuredContent).toBe(events.at(-1));
    expect(events.at(-1)).toMatchObject({ trigger: "init", status: "playing", isMyTurn: true, score: { black: 2, white: 2 } });
  });

  it("creates a room once the code arrives, and returns a live room without creating another", async () => {
    const createRoom = vi.fn();
    const { bridge, context, publish } = setup("dynamic", new MemoryStorage(), { createRoom });
    publish();
    createRoom.mockImplementationOnce(() => {
      bridge.publish(room(null, false, null));
      queueMicrotask(() => bridge.publish(room({})));
    });
    const created = await context.call("create_room");
    expect(created.structuredContent).toEqual({
      code: "ABC234",
      joinUrl: `${ORIGIN}/?join=ABC234`,
      state: bridge.current(),
    });
    expect(bridge.current()).toMatchObject({ trigger: "room_created", room: { state: "waiting", code: "ABC234" } });
    expect(JSON.stringify(bridge.current())).not.toContain(SEAT);
    const again = await context.call("create_room");
    expect(again.structuredContent).toMatchObject({ code: "ABC234" });
    expect(createRoom).toHaveBeenCalledTimes(1);
  });

  it("fails create_room as room_unavailable when the server cannot create or does not answer", async () => {
    vi.useFakeTimers();
    const createRoom = vi.fn();
    const { bridge, context, publish } = setup("dynamic", new MemoryStorage(), { createRoom });
    publish();
    createRoom.mockImplementationOnce(() => { bridge.publish(room(null, false, null)); bridge.publish(room(null, true, null)); });
    expect((await context.call("create_room")).structuredContent).toMatchObject({ code: "room_unavailable" });
    createRoom.mockImplementationOnce(() => undefined);
    const pending = context.call("create_room");
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).structuredContent).toMatchObject({ code: "room_unavailable" });
  });

  it("unregisters every tool on dispose", () => {
    const { bridge, context, publish } = setup();
    publish();
    bridge.dispose();
    expect(context.active.size).toBe(0);
  });
});
