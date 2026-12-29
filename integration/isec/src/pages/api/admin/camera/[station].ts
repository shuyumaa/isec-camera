import type { APIRoute } from "astro";
import { getMatches } from "../../../../data";
import { getStation, sendMatchToStation } from "../../../../server/camera";

/*
 * Admin-only. GET: who is on camera station N (links + QR codes).
 * POST {"match": "<match id>"}: put that match's two lineups on station N.
 * Drop into the ISEC repo at src/pages/api/admin/camera/[station].ts.
 */
const station = (v: string | undefined) => (v && /^[1-9]$/.test(v) ? Number(v) : 0);

export const GET: APIRoute = async ({ locals, params }) => {
  if (locals.user?.role !== "admin") return new Response("Not found", { status: 404 });
  const n = station(params.station);
  if (!n) return new Response("Bad station", { status: 400 });
  try { return Response.json(await getStation(n), { headers: { "Cache-Control": "no-store" } }); }
  catch { return Response.json({ error: "Camera server unreachable" }, { status: 502 }); }
};

export const POST: APIRoute = async ({ locals, params, request }) => {
  if (locals.user?.role !== "admin") return new Response("Not found", { status: 404 });
  const n = station(params.station);
  const { match: id, revision } = await request.json().catch(() => null) ?? {};
  if (!Number.isSafeInteger(revision)) return Response.json({ error: "Check station first" }, { status: 409 });
  const match = typeof id === "string" ? getMatches().find((m) => m.id === id) : undefined;
  if (!n || !match) return Response.json({ error: "Pick a station 1–9 and an existing match" }, { status: 400 });
  try { return Response.json(await sendMatchToStation(match, n, revision), { headers: { "Cache-Control": "no-store" } }); }
  catch { return Response.json({ error: "Camera server unreachable" }, { status: 502 }); }
};
