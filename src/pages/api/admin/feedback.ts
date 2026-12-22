import { dbFor, cf } from '../../../lib/cf';
export const prerender = false;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

export async function POST({ request, locals }) {
  const ADMIN_KEY = cf()?.ADMIN_KEY;
  if (!ADMIN_KEY) return json({ error: 'Admin review is not configured.' }, 503);

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }
  if (String(body.pw || '') !== ADMIN_KEY) return json({ error: 'Unauthorized.' }, 401);

  // Moderation is deliberately two-step: new → reviewed → done.
  const id = Number(body.id);
  const status = String(body.status || '');
  if (!Number.isSafeInteger(id) || id < 1 || !['reviewed', 'done'].includes(status)) {
    return json({ error: 'Invalid review action.' }, 400);
  }

  const db = dbFor(locals);
  const result = await db.prepare(
    "UPDATE feedback SET status = ? WHERE id = ? AND type = 'amenity' AND ((? = 'reviewed' AND status = 'new') OR (? = 'done' AND status = 'reviewed'))"
  ).bind(status, id, status, status).run();

  if (!result.meta?.changes) return json({ error: 'Submission not found or already closed.' }, 404);
  return json({ ok: true, id, status });
}
