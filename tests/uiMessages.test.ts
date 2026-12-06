import { describe, expect, it } from "vitest";
import { createBoard } from "../src/game/engine";
import { createRulesGame, projectRulesGame } from "../src/game/enhanced";
import type { MatchPlayer, MatchSnapshot } from "../src/game/protocol";
import type { MultiplayerState } from "../src/lib/multiplayer";
import { boardCellAriaLabel, boardGridAriaLabel, formatStatusBanner, UI_TEXT } from "../src/ui/messages";
import { projectCpu, projectRoom, type OthelloPayload } from "../src/webmcp/state";

function cpuPayload(overrides: { started?: boolean; finished?: boolean; turn?: 1 | 2 | null; passed?: 1 | 2 | null; board?: number[] } = {}): OthelloPayload {
  return projectCpu({
    id: "cpu-1",
    started: overrides.started ?? true,
    finished: overrides.finished ?? false,
    rules: {
      mode: "classic",
      board: overrides.board ?? createBoard(),
      turn: overrides.turn === undefined ? 1 : overrides.turn,
      passed: overrides.passed ?? null,
      effects: [],
    },
  }).payload;
}

function seat(id: string, color: 1 | 2, connected = true): MatchPlayer {
  return { id, name: id, styleId: "classic", color, connected, ready: true, wantsRematch: false, disconnectedAt: connected ? null : 1 };
}

function makeSnapshot(overrides: Partial<MatchSnapshot> = {}): MatchSnapshot {
  const game = createRulesGame("classic");
  const turn = overrides.turn === undefined ? 1 : overrides.turn;
  return {
    roomCode: "ABC234",
    matchId: "match-1",
    revision: 1,
    mode: "classic",
    hostId: "host",
    rules: { ...projectRulesGame(game), turn },
    board: game.board,
    turn,
    players: [seat("host", 1), seat("viewer", 2)],
    phase: "playing",
    result: null,
    lastMove: null,
    passed: null,
    moveCount: 0,
    startedAt: 1,
    endedAt: null,
    updatedAt: 1,
    serverTime: 1,
    ...overrides,
  };
}

function roomState(overrides: Partial<MultiplayerState> = {}): MultiplayerState {
  return {
    roomCode: "ABC234",
    snapshot: null,
    playerId: "host",
    status: "connected",
    error: null,
    pending: false,
    rejection: null,
    ...overrides,
  };
}

describe("Japanese UI messages", () => {
  it("uses Glossary-consistent Room Code terminology and Japanese sound labels", () => {
    expect(UI_TEXT.roomCodeLabel).toBe("ルームコード");
    expect(UI_TEXT.roomCodeLabel).not.toContain("ルーム ID");
    expect(UI_TEXT.roomCodeLabel).not.toContain("招待コード");
    expect(UI_TEXT.soundOn).toBe("サウンド オン");
    expect(UI_TEXT.soundOff).toBe("サウンド オフ");
  });

  it("formats CPU match states including idle, turns, pass, and win/lose/draw", () => {
    expect(formatStatusBanner({ state: cpuPayload({ started: false }), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "「新しい対局」で開始してください。",
      tone: "idle",
    });

    expect(formatStatusBanner({ state: cpuPayload(), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "あなたの番です（黒）",
      tone: "turn",
    });

    expect(formatStatusBanner({ state: cpuPayload({ turn: 2 }), role: "host", room: null, cpuThinking: true, invalidJoinCode: false })).toEqual({
      text: "CPUが考えています…",
      tone: "waiting",
    });

    expect(formatStatusBanner({ state: cpuPayload({ passed: 2 }), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "パスしました。あなたの番です（黒）",
      tone: "pass",
    });

    const stuckBoard = Array<number>(64).fill(0);
    stuckBoard[0] = 1;
    expect(formatStatusBanner({ state: cpuPayload({ board: stuckBoard }), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "置ける場所がありません。パスします。",
      tone: "pass",
    });

    const drawBoard = createBoard();
    expect(formatStatusBanner({ state: cpuPayload({ finished: true, turn: null, board: drawBoard }), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "引き分け（黒 2 - 白 2）",
      tone: "finished",
    });

    const blackWin = createBoard();
    blackWin[0] = 1;
    expect(formatStatusBanner({ state: cpuPayload({ finished: true, turn: null, board: blackWin }), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "あなたの勝ち！（黒 3 - 白 2）",
      tone: "finished",
    });

    const whiteWin = createBoard();
    whiteWin[0] = 2;
    expect(formatStatusBanner({ state: cpuPayload({ finished: true, turn: null, board: whiteWin }), role: "host", room: null, cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "CPUの勝ち（黒 2 - 白 3）",
      tone: "finished",
    });
  });

  it("formats Viewer Match room states including waiting, opponent_left, room-full, reconnecting, and invalid join code", () => {
    const waitingSnap = makeSnapshot({ phase: "waiting", turn: null, startedAt: null, players: [seat("host", 1)] });
    const waitingHost = projectRoom({ code: "ABC234", snapshot: waitingSnap, playerId: "host", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({ state: waitingHost, role: "host", room: roomState({ snapshot: waitingSnap }), cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "視聴者の参加を待っています…",
      tone: "waiting",
    });

    const connecting = projectRoom({ code: "ABC234", snapshot: null, playerId: null, lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({ state: connecting, role: "viewer", room: roomState({ status: "connecting" }), cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "ルームに接続しています…",
      tone: "waiting",
    });

    const leftSnap = makeSnapshot({ players: [seat("host", 1), seat("viewer", 2, false)] });
    const leftPayload = projectRoom({ code: "ABC234", snapshot: leftSnap, playerId: "host", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({ state: leftPayload, role: "host", room: roomState({ snapshot: leftSnap }), cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "相手との接続が切れました。復帰を待っています…",
      tone: "warning",
    });

    const endedPayload = projectRoom({ code: "ABC234", snapshot: null, playerId: null, lost: true, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({
      state: endedPayload,
      role: "viewer",
      room: roomState({ status: "error", rejection: { code: "room-full" }, error: "このルームは満室です（対戦は2人まで）。" }),
      cpuThinking: false,
      invalidJoinCode: false,
    })).toEqual({
      text: "このルームは満室です（対戦は2人まで）。",
      tone: "error",
    });

    expect(formatStatusBanner({
      state: endedPayload,
      role: "viewer",
      room: roomState({ status: "idle", roomCode: null, error: null }),
      cpuThinking: false,
      invalidJoinCode: true,
    })).toEqual({
      text: "参加URLのルームコードが無効です。URLを確認してください。",
      tone: "error",
    });

    const playingSnap = makeSnapshot();
    const playingViewer = projectRoom({ code: "ABC234", snapshot: playingSnap, playerId: "viewer", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({ state: playingViewer, role: "viewer", room: roomState({ snapshot: playingSnap, playerId: "viewer" }), cpuThinking: false, invalidJoinCode: false })).toEqual({
      text: "相手の番です（黒）",
      tone: "waiting",
    });

    expect(formatStatusBanner({
      state: playingViewer,
      role: "viewer",
      room: roomState({ snapshot: playingSnap, playerId: "viewer", status: "reconnecting", error: "オフラインです。接続が戻ると自動で再接続します。" }),
      cpuThinking: false,
      invalidJoinCode: false,
    })).toEqual({
      text: "オフラインです。接続が戻ると自動で再接続します。",
      tone: "warning",
    });
  });

  it("uses authoritative server winner and reason for Viewer Match disconnect, surrender, and abandoned finishes", () => {
    const tiedDisconnectSnap = makeSnapshot({
      phase: "finished",
      turn: null,
      endedAt: 2,
      result: { winner: 1, reason: "disconnect" },
    });
    const tiedHost = projectRoom({ code: "ABC234", snapshot: tiedDisconnectSnap, playerId: "host", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({
      state: tiedHost,
      role: "host",
      room: roomState({ snapshot: tiedDisconnectSnap, playerId: "host" }),
      cpuThinking: false,
      invalidJoinCode: false,
    })).toEqual({
      text: "あなたの勝ち！（黒 2 - 白 2・相手の切断）",
      tone: "finished",
    });

    const trailingBoard = createBoard();
    trailingBoard[0] = 2;
    trailingBoard[1] = 2;
    const trailingDisconnectSnap = makeSnapshot({
      phase: "finished",
      turn: null,
      endedAt: 2,
      board: trailingBoard,
      rules: { ...projectRulesGame(createRulesGame("classic")), board: trailingBoard, turn: null },
      result: { winner: 1, reason: "disconnect" },
    });
    const trailingHost = projectRoom({ code: "ABC234", snapshot: trailingDisconnectSnap, playerId: "host", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({
      state: trailingHost,
      role: "host",
      room: roomState({ snapshot: trailingDisconnectSnap, playerId: "host" }),
      cpuThinking: false,
      invalidJoinCode: false,
    })).toEqual({
      text: "あなたの勝ち！（黒 2 - 白 4・相手の切断）",
      tone: "finished",
    });

    const surrenderSnap = makeSnapshot({
      phase: "finished",
      turn: null,
      endedAt: 2,
      result: { winner: 2, reason: "surrender" },
    });
    const surrenderHost = projectRoom({ code: "ABC234", snapshot: surrenderSnap, playerId: "host", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({
      state: surrenderHost,
      role: "host",
      room: roomState({ snapshot: surrenderSnap, playerId: "host" }),
      cpuThinking: false,
      invalidJoinCode: false,
    })).toEqual({
      text: "相手の勝ち（黒 2 - 白 2・投了）",
      tone: "finished",
    });

    const abandonedSnap = makeSnapshot({
      phase: "finished",
      turn: null,
      endedAt: 2,
      result: { winner: null, reason: "abandoned" },
    });
    const abandonedHost = projectRoom({ code: "ABC234", snapshot: abandonedSnap, playerId: "host", lost: false, origin: "https://othello.example" }).payload;
    expect(formatStatusBanner({
      state: abandonedHost,
      role: "host",
      room: roomState({ snapshot: abandonedSnap, playerId: "host" }),
      cpuThinking: false,
      invalidJoinCode: false,
    })).toEqual({
      text: "対局が中断されました（黒 2 - 白 2）",
      tone: "finished",
    });
  });

  it("formats Japanese accessibility labels for the board and cells while keeping A1-H8 coordinates", () => {
    expect(boardGridAriaLabel()).toContain("オセロ盤");
    expect(boardGridAriaLabel("shield")).toContain("シールド");
    expect(boardCellAriaLabel({ cell: "D3", value: 0, legal: true, target: false })).toBe("D3、空きマス、置けるマス");
    expect(boardCellAriaLabel({ cell: "D4", value: 2, legal: false, target: false })).toBe("D4、白の石、押すとジャンプ");
    expect(boardCellAriaLabel({ cell: "E4", value: 1, legal: false, target: false, shieldOwner: 1 })).toBe("E4、黒の石、押すとジャンプ、黒のシールド");
  });
});
