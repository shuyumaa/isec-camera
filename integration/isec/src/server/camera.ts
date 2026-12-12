import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Match, Player } from "../data/types";
import { getPlayers, team } from "../data";

/*
 * Client for the ISEC Camera server (cam.isec.net.cn). Drop into the ISEC repo at src/server/camera.ts.
 * Env: CAMERA_ORIGIN (https://cam.isec.net.cn), CAMERA_SECRET (= ISEC_SECRET in the camera server's .env).
 * Requests are signed with HMAC-SHA256 over METHOD \n PATH \n TIMESTAMP \n NONCE \n sha256(body).
 */
const ORIGIN = process.env.CAMERA_ORIGIN ?? "https://cam.isec.net.cn";

export interface CameraSeat { seat: string; ref: string; name: string; team: string; link: string | null; qr: string | null; hls: string }
export interface CameraStation { station: number; seats: CameraSeat[] }

async function signed(method: "GET" | "PUT", path: string, body = ""): Promise<CameraStation> {
  const secret = process.env.CAMERA_SECRET;
  if (!secret || secret.length < 32) throw new Error("CAMERA_SECRET is not set");
  const ts = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(18).toString("base64url");
  const sig = createHmac("sha256", secret).update([method, path, ts, nonce, createHash("sha256").update(body).digest("hex")].join("\n")).digest("hex");
  const r = await fetch(ORIGIN + path, {
    method, body: body || undefined, signal: AbortSignal.timeout(8000), redirect: "error",
    headers: { "content-type": "application/json", "x-isec-timestamp": ts, "x-isec-nonce": nonce, "x-isec-signature": sig },
  });
  if (!r.ok) throw new Error(`camera server said ${r.status}`);
  return r.json();
}

/** Active players of a team in lineup order (Player.order, then nickname), at most 6 (5 + 1 sub). */
export function lineup(teamSlug: string): Player[] {
  return getPlayers()
    .filter((p) => p.team === teamSlug && (p.status ?? "active") === "active")
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.nickname.localeCompare(b.nickname))
    .slice(0, 6);
}

/** Put a match on camera station 1–9: team A takes seats A1–A6, team B seats B1–B6. Idempotent. */
export function sendMatchToStation(match: Match, station: number): Promise<CameraStation> {
  const side = (slug: string, s: "A" | "B") => lineup(slug).map((p, i) => ({ ref: p.slug, name: p.nickname, side: s, order: i + 1 }));
  const body = JSON.stringify({
    match: match.id,
    teams: { A: { slug: match.teamA, name: team(match.teamA).name }, B: { slug: match.teamB, name: team(match.teamB).name } },
    players: [...side(match.teamA, "A"), ...side(match.teamB, "B")],
  });
  return signed("PUT", `/api/isec/v1/stations/${station}`, body);
}

export const getStation = (station: number) => signed("GET", `/api/isec/v1/stations/${station}`);
