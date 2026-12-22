import { dbFor } from '../../lib/cf';
// POST /api/feedback — stores feedback and community-submitted amenity corrections in D1.
export const prerender = false;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

export async function POST({ request, locals }) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 12000) return json({ error: 'Submission is too large' }, 413);

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid submission.' }, 400);

  // Quietly accept honeypot submissions without writing spam to D1.
  if (String(body.website || '').trim()) return json({ ok: true });

  const type = ['update', 'feature', 'issue', 'amenity'].includes(body.type) ? body.type : 'feature';
  const email = String(body.email || '').trim().slice(0, 200);
  const url = String(body.url || '').trim().slice(0, 500);
  const rawMessage = String(body.message || '').trim();
  let message = rawMessage.slice(0, 2000);

  if (type === 'amenity') {
    let contribution: any;
    try {
      contribution = JSON.parse(rawMessage.slice(0, 6000));
    } catch {
      return json({ error: 'The contribution details are invalid.' }, 400);
    }
    const required = ['locality', 'district', 'state', 'category', 'details'];
    if (required.some((key) => !String(contribution?.[key] || '').trim())) {
      return json({ error: 'Please include locality, district, state, amenity type and details.' }, 400);
    }
    if (String(contribution.details).trim().length > 1200) {
      return json({ error: 'Details must be 1,200 characters or fewer.' }, 400);
    }
    let source = String(contribution.source || '').trim().slice(0, 500);
    if (source) {
      try {
        const parsed = new URL(source);
        if (!['https:', 'http:'].includes(parsed.protocol)) source = '';
      } catch {
        source = '';
      }
    }
    message = JSON.stringify({
      locality: String(contribution.locality).trim().slice(0, 120),
      district: String(contribution.district).trim().slice(0, 120),
      state: String(contribution.state).trim().slice(0, 120),
      pincode: String(contribution.pincode || '').replace(/\D/g, '').slice(0, 6),
      category: String(contribution.category).trim().slice(0, 80),
      details: String(contribution.details).trim().slice(0, 1200),
      source,
    });
  }

  if (!message) return json({ error: 'Message required' }, 400);

  const db = dbFor(locals);
  await db.prepare(`
    INSERT INTO feedback (type, message, email, url, created_at)
    VALUES (?, ?, ?, ?, datetime('now'))
  `).bind(type, message, email || null, url).run();

  return json({ ok: true, status: 'received' }, 201);
}
