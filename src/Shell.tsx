import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import GameBoard from "./components/GameBoard";
import { configureGameAudio, startGameAudio, unlockGameAudio } from "./lib/gameAudio";
import { MultiplayerClient, getSeatToken, resolvePartyHost, type MultiplayerState } from "./lib/multiplayer";
import { MusicPlayer } from "./lib/music";
import { useGame } from "./lib/useGame";
import type { MatchSnapshot } from "./game/protocol";
import { createOthelloBridge, findModelContext, windowDispatcher, type BridgeActions, type OthelloBridge } from "./webmcp/bridge";
import { hostHref, type Launch } from "./webmcp/launch";
import { squareToIndex } from "./webmcp/square";
import { projectCpu, projectRoom, type OthelloPayload, type Projection } from "./webmcp/state";

/** One room connection. A new room gets a new session, so a leaving room never leaks into the next. */
interface RoomSession {
  client: MultiplayerClient;
  knownCode: string | null;
  last: { snapshot: MatchSnapshot; playerId: string | null } | null;
}

const ROOM_CONNECT_GRACE_MS = 5_000;
const NO_ROOM = { subscribe: () => () => {}, getSnapshot: () => null };

function openRoom(role: Launch["role"], code: string | null): RoomSession {
  const endpoint = resolvePartyHost(import.meta.env.VITE_PARTYKIT_HOST, import.meta.env.DEV, window.location);
  const profile = { id: role, name: role === "host" ? "2ring Streamer" : "Viewer", styleId: role === "host" ? "classic" : "panda" };
  const client = new MultiplayerClient(profile, endpoint);
  if (code) client.joinRoom(code);
  else if (role === "host") client.createRoom("classic");
  return { client, knownCode: code, last: null };
}

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function statusLine(state: OthelloPayload, role: Launch["role"], room: MultiplayerState | null, cpuThinking: boolean): string {
  const { black, white } = state.score;
  if (state.room.state === "ended" && state.status !== "finished") return "Room ended.";
  if (state.status === "finished") {
    const result = black === white ? "Draw" : `${black > white ? "Black" : "White"} wins`;
    return state.room.state === "ended" && room?.error && !room.snapshot ? `Room ended. ${room.error}` : `${result} ${black}-${white}.`;
  }
  if (state.room.state === "waiting") return room?.snapshot ? (role === "host" ? "Waiting for a viewer to join." : "Waiting for the host.") : "Connecting to the room.";
  if (state.room.state === "opponent_left") return "Opponent disconnected. Waiting for them to return.";
  if (state.status === "idle") return state.room.mode === "cpu" ? "Press New game to start." : "Starting the match.";
  const passNote = state.status === "pass" ? "Pass. " : "";
  if (state.isMyTurn) return `${passNote}Your turn.`;
  return `${passNote}${state.room.mode === "cpu" ? (cpuThinking ? "CPU is thinking." : "CPU turn.") : "Opponent's turn."}`;
}

export default function Shell({ launch }: { launch: Launch }) {
  const [sound, setSound] = useState(launch.sound);
  const [session, setSession] = useState<RoomSession | null>(() => launch.role === "viewer" || launch.roomCode ? openRoom(launch.role, launch.roomCode) : null);
  const game = useGame(session === null, sound);
  const room = useSyncExternalStore(session?.client.subscribe ?? NO_ROOM.subscribe, session?.client.getSnapshot ?? NO_ROOM.getSnapshot);
  const [music] = useState(() => new MusicPlayer());
  const bridge = useRef<OthelloBridge | null>(null);

  const snapshot = room?.snapshot ?? session?.last?.snapshot ?? null;
  const playerId = room?.playerId ?? session?.last?.playerId ?? null;
  const lost = !room || room.status === "error" || room.roomCode === null;
  const projection: Projection = useMemo(() => session
    ? projectRoom({
      code: snapshot?.roomCode ?? session.knownCode,
      snapshot,
      playerId,
      lost,
      origin: window.location.origin,
    })
    : projectCpu({ id: game.state.id, started: game.state.started, finished: game.state.finished, rules: game.state }),
  [session, snapshot, playerId, lost, game.state]);
  const state = projection.payload;

  const actions: BridgeActions = {
    startGame: () => {
      session?.client.leave();
      setSession(null);
      game.reset("normal", "classic");
    },
    createRoom: () => {
      session?.client.leave();
      setSession(openRoom("host", null));
    },
    move: (index) => (session ? session.client.move(index) : game.move(index)),
  };
  const latestActions = useRef(actions);
  latestActions.current = actions;

  useEffect(() => {
    const created = createOthelloBridge({
      modelContext: launch.role === "host" ? findModelContext(document, navigator) : null,
      storage: browserStorage(),
      dispatch: windowDispatcher(window),
      now: Date.now,
      enumMode: launch.enumMode,
      origin: window.location.origin,
      seatToken: getSeatToken,
      actions: {
        startGame: () => latestActions.current.startGame(),
        createRoom: () => latestActions.current.createRoom(),
        move: (index) => latestActions.current.move(index),
      },
    });
    bridge.current = created;
    return () => { created.dispose(); bridge.current = null; };
  }, [launch]);
  const [connectGraceOver, setConnectGraceOver] = useState(false);
  const awaitingFirstSnapshot = session !== null && snapshot === null && !lost && !connectGraceOver;
  useEffect(() => {
    setConnectGraceOver(false);
    if (!session) return;
    const timer = setTimeout(() => setConnectGraceOver(true), ROOM_CONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [session]);
  // A room without its first snapshot would publish a fake "waiting" seatless state, so hold it briefly.
  useEffect(() => { if (!awaitingFirstSnapshot) bridge.current?.publish(projection); }, [projection, awaitingFirstSnapshot]);
  useEffect(() => { if (room?.rejection) bridge.current?.reportRejection(room.rejection.code); }, [room?.rejection]);

  useEffect(() => {
    if (session && room?.snapshot) session.last = { snapshot: room.snapshot, playerId: room.playerId };
  }, [session, room]);
  useEffect(() => {
    if (!session) return;
    const online = () => session.client.setOnline(navigator.onLine);
    const detachPageLifecycle = session.client.attachPageLifecycle(window);
    online();
    window.addEventListener("online", online);
    window.addEventListener("offline", online);
    return () => {
      detachPageLifecycle();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", online);
    };
  }, [session]);
  // Both roles ready themselves, so opening the join URL is enough to start the match.
  useEffect(() => {
    const me = room?.snapshot?.players.find((player) => player.id === room.playerId);
    if (room?.status === "connected" && !room.pending && room.snapshot?.phase === "waiting" && me && !me.ready) session?.client.ready();
  }, [session, room]);
  const roomCode = state.room.code;
  useEffect(() => {
    if (launch.role !== "host") return;
    const next = hostHref(window.location.href, session ? roomCode : null);
    if (next !== window.location.href) window.history.replaceState(null, "", next);
  }, [launch.role, session, roomCode]);

  useEffect(() => startGameAudio(), []);
  useEffect(() => { configureGameAudio(sound, "zen"); }, [sound]);
  const scene = state.status === "playing" || state.status === "pass" ? "match" : "menu";
  useEffect(() => music.configure({ enabled: sound, volume: 0.25, scene, victoryId: null }), [music, sound, scene]);
  useEffect(() => music.start(), [music]);
  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    configureGameAudio(next, "zen");
    music.configure({ enabled: next, volume: 0.25, scene, victoryId: null });
    if (next) { void unlockGameAudio(); music.activate(); }
  };

  const legal = useMemo(() => state.legalMoves.map(squareToIndex), [state.legalMoves]);
  const board = useMemo(() => Array.from(state.board, (cell) => (cell === "B" ? 1 : cell === "W" ? 2 : 0)), [state.board]);
  const you = (color: "black" | "white") => (state.myColor === color ? " (you)" : "");

  return (
    <main className="shell" data-role={launch.role} data-status={state.status} data-room-state={state.room.state}>
      <section className="shell__board">
        <GameBoard
          key={projection.gameKey}
          board={board}
          legalMoves={legal}
          selected={null}
          onSelect={(index) => latestActions.current.move(index)}
          disabled={!state.isMyTurn || (session === null && game.busy)}
          styleId="classic"
          styleIds={{ 1: "classic", 2: "panda" }}
        />
      </section>
      <aside className="shell__panel">
        <h1 className="shell__title">2ring Othello</h1>
        {state.room.mode === "viewer" && (
          <div className="shell__room">
            <span className="shell__label">Room Code</span>
            <strong className="shell__code" data-room-code={state.room.code ?? ""}>{state.room.code ?? "······"}</strong>
            {state.room.joinUrl && <span className="shell__join" data-join-url={state.room.joinUrl}>{state.room.joinUrl}</span>}
          </div>
        )}
        <dl className="shell__score">
          <div data-active={state.currentTurn === "black"}><dt><span className="shell__disc shell__disc--black" />Black{you("black")}</dt><dd>{state.score.black}</dd></div>
          <div data-active={state.currentTurn === "white"}><dt><span className="shell__disc shell__disc--white" />White{you("white")}</dt><dd>{state.score.white}</dd></div>
        </dl>
        <p className="shell__status" role="status" aria-live="polite">{statusLine(state, launch.role, room, game.busy)}</p>
        <div className="shell__actions">
          {launch.role === "host" && <button type="button" onClick={() => latestActions.current.startGame()}>New game</button>}
          {launch.role === "host" && <button type="button" onClick={() => latestActions.current.createRoom()}>Create room</button>}
          <button type="button" aria-pressed={sound} onClick={toggleSound}>{sound ? "Sound on" : "Sound off"}</button>
        </div>
      </aside>
    </main>
  );
}
