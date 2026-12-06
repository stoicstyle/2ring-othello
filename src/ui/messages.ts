import type { MatchSnapshot } from "../game/protocol";
import type { MultiplayerState } from "../lib/multiplayer";
import type { Launch } from "../webmcp/launch";
import type { Color, OthelloPayload } from "../webmcp/state";

export type StatusTone = "idle" | "turn" | "waiting" | "pass" | "finished" | "warning" | "error";

export interface StatusBanner {
  text: string;
  tone: StatusTone;
}

export const UI_TEXT = {
  title: "2ring オセロ",
  roomCodeLabel: "ルームコード",
  black: "黒",
  white: "白",
  youBadge: "あなた",
  newGame: "新しい対局",
  createRoom: "対戦ルーム作成",
  soundOn: "サウンド オン",
  soundOff: "サウンド オフ",
  soundMuteAria: "サウンドをオフにする",
  soundUnmuteAria: "サウンドをオンにする",
  boardRegionAria: "オセロ盤",
  panelRegionAria: "対局情報と操作",
  scoreAria: "スコア",
  hostPlayerName: "配信者",
  viewerPlayerName: "視聴者",
} as const;

const colorLabel = (color: Color): string => (color === "black" ? UI_TEXT.black : UI_TEXT.white);

export interface StatusBannerInput {
  state: OthelloPayload;
  role: Launch["role"];
  room: MultiplayerState | null;
  snapshot?: MatchSnapshot | null;
  cpuThinking: boolean;
  invalidJoinCode: boolean;
}

export function formatStatusBanner({ state, role, room, snapshot, cpuThinking, invalidJoinCode }: StatusBannerInput): StatusBanner {
  const activeSnapshot = snapshot ?? room?.snapshot ?? null;
  if (invalidJoinCode) {
    return { text: "参加URLのルームコードが無効です。URLを確認してください。", tone: "error" };
  }
  if (state.room.state === "ended" && activeSnapshot?.phase !== "finished") {
    if (room?.rejection?.code === "room-full") {
      return { text: "このルームは満室です（対戦は2人まで）。", tone: "error" };
    }
    if (room?.error) {
      return { text: room.error, tone: "error" };
    }
    return { text: "対戦ルームが終了しました。", tone: "warning" };
  }
  if (state.status === "finished") {
    const { black, white } = state.score;
    const score = `黒 ${black} - 白 ${white}`;
    const serverResult = state.room.mode === "viewer" && activeSnapshot?.phase === "finished"
      ? activeSnapshot.result
      : null;
    const reason = serverResult?.reason ?? null;
    const winner: Color | null = serverResult
      ? (serverResult.winner === 1 ? "black" : serverResult.winner === 2 ? "white" : null)
      : (black === white ? null : black > white ? "black" : "white");
    if (winner === null) {
      if (reason === "abandoned") return { text: `対局が中断されました（${score}）`, tone: "finished" };
      return { text: `引き分け（${score}）`, tone: "finished" };
    }
    const isMyWin = state.myColor !== null && state.myColor === winner;
    const reasonNote = reason === "disconnect"
      ? (isMyWin ? "・相手の切断" : state.myColor !== null ? "・切断により終了" : "・切断による決着")
      : reason === "surrender"
        ? (isMyWin ? "・相手の投了" : state.myColor !== null ? "・投了" : "・投了による決着")
        : "";
    if (state.myColor !== null) {
      if (isMyWin) {
        return { text: `あなたの勝ち！（${score}${reasonNote}）`, tone: "finished" };
      }
      const winnerName = state.room.mode === "cpu" ? "CPU" : "相手";
      return { text: `${winnerName}の勝ち（${score}${reasonNote}）`, tone: "finished" };
    }
    return { text: `${colorLabel(winner)}の勝ち（${score}${reasonNote}）`, tone: "finished" };
  }
  if (room?.status === "reconnecting") {
    return { text: room.error ?? "ルームに再接続しています…", tone: "warning" };
  }
  if (state.room.state === "waiting") {
    if (activeSnapshot) {
      return {
        text: role === "host" ? "視聴者の参加を待っています…" : "配信者の準備を待っています…",
        tone: "waiting",
      };
    }
    return { text: "ルームに接続しています…", tone: "waiting" };
  }
  if (state.room.state === "opponent_left") {
    return { text: "相手との接続が切れました。復帰を待っています…", tone: "warning" };
  }
  if (state.status === "idle") {
    return {
      text: state.room.mode === "cpu" ? "「新しい対局」で開始してください。" : "対局を開始しています…",
      tone: "idle",
    };
  }
  if (state.status === "pass" && state.isMyTurn && state.legalMoves.length === 0) {
    return { text: "置ける場所がありません。パスします。", tone: "pass" };
  }
  const passPrefix = state.status === "pass" ? "パスしました。" : "";
  if (state.isMyTurn) {
    const myColorSuffix = state.myColor ? `（${colorLabel(state.myColor)}）` : "";
    return {
      text: `${passPrefix}あなたの番です${myColorSuffix}`,
      tone: state.status === "pass" ? "pass" : "turn",
    };
  }
  if (state.room.mode === "cpu") {
    return {
      text: `${passPrefix}${cpuThinking ? "CPUが考えています…" : "CPUの番です"}`,
      tone: state.status === "pass" ? "pass" : "waiting",
    };
  }
  const turnSuffix = state.currentTurn ? `（${colorLabel(state.currentTurn)}）` : "";
  return {
    text: `${passPrefix}相手の番です${turnSuffix}`,
    tone: state.status === "pass" ? "pass" : "waiting",
  };
}

export function boardGridAriaLabel(targetMode?: "shield" | "corner" | null): string {
  if (targetMode) {
    const ability = targetMode === "shield" ? "シールド" : "角の予約";
    return `オセロ盤。${ability}の対象となるハイライトされたマスを選び、矢印キーで移動して Enter または Space キーで決定します。`;
  }
  return "オセロ盤。矢印キーでマスを移動し、Enter または Space キーで石を置くかキャラクターをジャンプさせます。";
}

export interface BoardCellAriaInput {
  cell: string;
  value: number;
  legal: boolean;
  target: boolean;
  targetMode?: "shield" | "corner" | null;
  shieldOwner?: 1 | 2 | null;
  cornerOwner?: 1 | 2 | null;
}

export function boardCellAriaLabel({
  cell,
  value,
  legal,
  target,
  targetMode,
  shieldOwner,
  cornerOwner,
}: BoardCellAriaInput): string {
  const parts = [cell];
  if (value === 1) parts.push("黒の石、押すとジャンプ");
  else if (value === 2) parts.push("白の石、押すとジャンプ");
  else parts.push("空きマス");
  if (legal) parts.push("置けるマス");
  if (target && targetMode) parts.push(`${targetMode === "shield" ? "シールド" : "角の予約"}の対象`);
  if (shieldOwner) parts.push(`${shieldOwner === 1 ? "黒" : "白"}のシールド`);
  if (cornerOwner) parts.push(`${cornerOwner === 1 ? "黒" : "白"}の角予約`);
  return parts.join("、");
}
