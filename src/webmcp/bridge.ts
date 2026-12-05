import { ALL_SQUARES, nonEmpty } from "./square";
import { deriveTrigger, samePayload, type OthelloStateEvent, type Projection } from "./state";
import {
  CREATE_ROOM_TOOL, GET_STATE_TOOL, START_GAME_TOOL, placePieceTool, toolResult, validatePlacement,
  type PlacementRejection, type ToolResult, type ToolSpec,
} from "./tools";

export const STATE_EVENT = "2ring:othello:state";
export const STATE_VERSION_KEY = "2ring.othello.stateVersion";

export type EnumMode = "dynamic" | "static";
export interface WebMcpTool extends ToolSpec { execute(input: unknown): Promise<ToolResult> }
/** Measured in Chrome: unregistering means aborting the signal passed at registration. */
export interface ModelContextLike { registerTool(tool: WebMcpTool, options: { signal: AbortSignal }): unknown }
export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }

export interface BridgeActions {
  startGame(): void;
  createRoom(): void;
  /** False when the move could not be sent, for example while the room socket reconnects. */
  move(index: number): boolean;
}
export interface BridgeOptions {
  modelContext: ModelContextLike | null;
  storage: StorageLike | null;
  dispatch(detail: OthelloStateEvent): void;
  now(): number;
  enumMode: EnumMode;
  origin: string;
  actions: BridgeActions;
  timeouts?: Partial<Record<"start" | "room" | "move", number>>;
}
export interface OthelloBridge {
  publish(next: Projection): void;
  /** A room command was rejected by the server. */
  reportRejection(serverCode: string): void;
  current(): OthelloStateEvent | null;
  dispose(): void;
}

type FailureCode = PlacementRejection | "timeout" | "room_unavailable" | "server_rejected" | "not_ready" | "disposed" | "not_connected" | "room_ended";
class ToolFailure extends Error {
  constructor(readonly code: FailureCode, message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}
interface Waiter {
  settle(event: OthelloStateEvent, gameKey: string): OthelloStateEvent | ToolFailure | null;
  onServerRejection: boolean;
  resolve(event: OthelloStateEvent): void;
  reject(failure: ToolFailure): void;
}

const LIVE_ROOM = new Set(["waiting", "playing", "opponent_left"]);

export function windowDispatcher(target: Window): (detail: OthelloStateEvent) => void {
  return (detail) => {
    (target as Window & { __2RING_OTHELLO_STATE__?: OthelloStateEvent }).__2RING_OTHELLO_STATE__ = detail;
    target.dispatchEvent(new CustomEvent(STATE_EVENT, { detail }));
  };
}

export function findModelContext(doc: unknown, nav: unknown): ModelContextLike | null {
  const usable = (owner: unknown) => {
    const candidate = (owner as { modelContext?: unknown } | undefined)?.modelContext;
    return candidate && typeof (candidate as ModelContextLike).registerTool === "function" ? candidate as ModelContextLike : null;
  };
  return usable(doc) ?? usable(nav);
}

export function createOthelloBridge(options: BridgeOptions): OthelloBridge {
  const timeouts = { start: 5_000, room: 10_000, move: 5_000, ...options.timeouts };
  const registrations = new Map<string, AbortController>();
  const waiters = new Set<Waiter>();
  let last: { projection: Projection; event: OthelloStateEvent } | null = null;
  let version = readVersion();
  let placeKey: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;

  function readVersion(): number {
    try {
      const stored = Number(options.storage?.getItem(STATE_VERSION_KEY));
      return Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
    } catch { return 0; }
  }
  function nextVersion(): number {
    // Another tab of the same profile may have advanced the shared counter.
    version = Math.max(version, readVersion()) + 1;
    try { options.storage?.setItem(STATE_VERSION_KEY, String(version)); } catch { /* The in-memory counter still increases. */ }
    return version;
  }

  function register(spec: ToolSpec, execute: (input: unknown) => Promise<ToolResult>): void {
    const context = options.modelContext;
    if (!context || disposed) return;
    unregister(spec.name);
    const controller = new AbortController();
    try {
      context.registerTool({ ...spec, execute }, { signal: controller.signal });
      registrations.set(spec.name, controller);
    } catch (error) {
      console.warn(`WebMCP registration failed for ${spec.name}`, error);
    }
  }
  function unregister(name: string): void {
    registrations.get(name)?.abort();
    registrations.delete(name);
  }

  function wait(timeoutMs: number, timeout: ToolFailure, settle: Waiter["settle"], onServerRejection = false, cancel?: AbortSignal): Promise<OthelloStateEvent> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(waiter); reject(timeout); }, timeoutMs);
      const done = () => { clearTimeout(timer); waiters.delete(waiter); };
      const waiter: Waiter = {
        settle, onServerRejection,
        resolve: (event) => { done(); resolve(event); },
        reject: (failure) => { done(); reject(failure); },
      };
      waiters.add(waiter);
      cancel?.addEventListener("abort", () => waiter.reject(cancel.reason as ToolFailure), { once: true });
    });
  }

  /** Mutating tools run one at a time so each waits on the state its own action produced. */
  function serial(task: () => Promise<ToolResult>): Promise<ToolResult> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }
  async function guarded(task: (state: OthelloStateEvent, gameKey: string) => Promise<unknown>): Promise<ToolResult> {
    try {
      if (!last) throw new ToolFailure("not_ready", "The game has not published its first state yet.");
      return toolResult(await task(last.event, last.projection.gameKey));
    } catch (error) {
      const failure = error instanceof ToolFailure ? error : new ToolFailure("not_ready", String(error));
      return toolResult({ code: failure.code, message: failure.message, ...failure.extra, state: last?.event ?? null }, true);
    }
  }

  const startGame = () => serial(() => guarded(async (_before, beforeKey) => {
    const started = wait(timeouts.start, new ToolFailure("timeout", "The new game did not start in time."),
      (event, gameKey) => event.room.mode === "cpu" && event.status !== "idle" && gameKey !== beforeKey ? event : null);
    options.actions.startGame();
    return started;
  }));

  const createRoom = () => serial(() => guarded(async (before) => {
    const roomResult = (event: OthelloStateEvent) => ({
      code: event.room.code,
      joinUrl: event.room.joinUrl,
      state: event,
    });
    if (before.room.mode === "viewer" && before.room.code && LIVE_ROOM.has(before.room.state)) return roomResult(before);
    const created = wait(timeouts.room, new ToolFailure("room_unavailable", "The room was not created within 10 seconds."), (event) => {
      if (event.room.mode !== "viewer") return null;
      if (event.room.code && LIVE_ROOM.has(event.room.state)) return event;
      return event.room.state === "ended" && event.room.code === null ? new ToolFailure("room_unavailable", "The room server could not create a room.") : null;
    });
    options.actions.createRoom();
    return roomResult(await created);
  }));

  const placePiece = (input: unknown) => serial(() => guarded(async (before) => {
    const placement = validatePlacement(before, input);
    if (!placement.ok) throw new ToolFailure(placement.code, placement.message);
    const unsent = new AbortController();
    const moved = wait(timeouts.move, new ToolFailure("timeout", `${placement.square} was not confirmed within 5 seconds.`),
      (event) => event.board !== before.board && event.board[placement.index] !== "." ? event
        : event.room.state === "ended" ? new ToolFailure("room_ended", "The room ended before the move was confirmed.")
        : null, true, unsent.signal);
    if (!options.actions.move(placement.index)) unsent.abort(new ToolFailure("not_connected", "The room connection is not ready to send the move. Call get_state and retry."));
    return moved;
  }));

  function syncPlacePiece(event: OthelloStateEvent): void {
    if (options.enumMode === "static") {
      if (!registrations.has("place_piece")) register(placePieceTool(ALL_SQUARES), placePiece);
      return;
    }
    const legal = event.isMyTurn ? nonEmpty(event.legalMoves) : null;
    const key = legal ? legal.join(",") : null;
    if (key === placeKey) return;
    placeKey = key;
    // Re-registering a live name throws, so the old registration is aborted first.
    unregister("place_piece");
    if (legal) register(placePieceTool(legal), placePiece);
  }

  function publish(next: Projection): void {
    if (disposed) return;
    if (last && last.projection.gameKey === next.gameKey && samePayload(last.projection.payload, next.payload)) return;
    const trigger = deriveTrigger(last?.projection ?? null, next);
    const event: OthelloStateEvent = { stateVersion: nextVersion(), ...next.payload, observedAtMs: options.now(), trigger };
    const first = !last;
    last = { projection: next, event };
    options.dispatch(event);
    if (first) {
      register(GET_STATE_TOOL, () => guarded(async (state) => state));
      register(START_GAME_TOOL, startGame);
      register(CREATE_ROOM_TOOL, createRoom);
    }
    syncPlacePiece(event);
    for (const waiter of [...waiters]) {
      const outcome = waiter.settle(event, next.gameKey);
      if (outcome instanceof ToolFailure) waiter.reject(outcome);
      else if (outcome) waiter.resolve(outcome);
    }
  }

  return {
    publish,
    reportRejection(serverCode) {
      for (const waiter of [...waiters]) {
        if (waiter.onServerRejection) waiter.reject(new ToolFailure("server_rejected", `The room server rejected the move (${serverCode}).`, { serverCode }));
      }
    },
    current: () => last?.event ?? null,
    dispose() {
      disposed = true;
      for (const name of [...registrations.keys()]) unregister(name);
      for (const waiter of [...waiters]) waiter.reject(new ToolFailure("disposed", "The game page is closing."));
    },
  };
}
