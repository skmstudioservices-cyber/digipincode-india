// src/pages/sitemap/pages.xml.ts — static pages and locality landing pages
// Phase 8.5 (11 Dec 2026): the 2026 festival hubs and their city pages (Chhath
// 39 + hub, Diwali 45 + hub, Karva Chauth hub = 87 URLs) were removed from the
// site because every one of them was past-dated (Diwali 8 Nov, Chhath 13-16 Nov,
// Karva Chauth 29 Oct). A sitemap must list pages that exist and are useful, so
// they are gone from here too — this file no longer imports festival data at all.
export const prerender = false;
import { LOCALITIES } from '../../data/localities.js';

export async function GET({ request, locals }) {
  const base = new URL(request.url).origin;
  const now = new Date().toISOString().slice(0, 10);
  const coreUrls = [
    '/',
    '/states',
    '/digipin/',
    '/about',
    '/contact',
    '/privacy-policy',
    '/terms',
    '/disclaimer',
    // 11 Dec 2026 (phase 10.2): '/saved' removed. Phase 10.1 proved /saved/ is
    // noindex by design (a private, device-local list), so listing it here asked
    // Google to crawl a page that then refused indexing. The page stays live and
    // footer-linked; it is just no longer advertised in the sitemap.
  ];
  const localityUrls = LOCALITIES.map((l) => `/pin-code/${l.slug}/`);

  const urls = [...coreUrls, ...localityUrls];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${base}${u.startsWith('/') ? u : '/' + u}</loc><lastmod>${now}</lastmod></url>`)
    .join('\n')}\n</urlset>`;

  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400, s-maxage=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
