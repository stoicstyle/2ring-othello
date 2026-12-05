import { ROOM_CODE_PATTERN } from "../game/protocol";
import type { EnumMode } from "./bridge";

/** No join param is the host (the streamer). /?join=CODE is the viewer. */
export interface Launch {
  role: "host" | "viewer";
  /** Host: the room to resume from ?host=CODE. Viewer: the room to join, or null when the code is invalid. */
  roomCode: string | null;
  sound: boolean;
  enumMode: EnumMode;
}

const roomCode = (value: string | null): string | null => {
  const code = value?.trim().toUpperCase() ?? "";
  return ROOM_CODE_PATTERN.test(code) ? code : null;
};

export function parseLaunch(href: string): { launch: Launch; seatToken: string | null; cleanHref: string | null } {
  const url = new URL(href);
  const params = url.searchParams;
  const role = params.has("join") ? "viewer" : "host";
  const fragment = new URLSearchParams(url.hash.slice(1));
  const seat = fragment.get("seat");
  url.hash = "";
  return {
    launch: {
      role,
      roomCode: roomCode(params.get(role === "viewer" ? "join" : "host")),
      sound: params.get("sound") === "on",
      enumMode: params.get("enum") === "static" ? "static" : "dynamic",
    },
    seatToken: role === "host" && seat && /^[a-f0-9]{64}$/.test(seat) ? seat : null,
    cleanHref: fragment.has("seat") ? url.href : null,
  };
}

/** Takes the private seat key out of the address bar before anything else can read or share it. */
export function consumeLaunch(
  win: { location: { href: string }; history: Pick<History, "replaceState"> },
  storeSeatToken: (token: string) => unknown,
): Launch {
  const { launch, seatToken, cleanHref } = parseLaunch(win.location.href);
  if (seatToken) storeSeatToken(seatToken);
  if (cleanHref) win.history.replaceState(null, "", cleanHref);
  return launch;
}

/** The host address for the current room, keeping other query params such as sound and enum. */
export function hostHref(href: string, code: string | null): string {
  const url = new URL(href);
  if (code) url.searchParams.set("host", code);
  else url.searchParams.delete("host");
  url.hash = "";
  return url.href;
}
