// Central site config — single source of truth.
// Custom domain link hote hi sirf SITE_URL change karo, baaki sab auto-switch.
export const SITE = {
  name: 'Digipincode',
  url: 'https://digipincode.india-in.workers.dev',
  email: 'skmstudio.services@gmail.com',
  title: 'India Pincode Directory',
  tagline: 'Every pincode, village, and panchayat in India — searchable.',
  sitemapPath: '/sitemap.xml',
};

// Facilities block gating (B10): the "Facilities & basic details" block is empty
// ("Coming soon") until facility data lands — thin content hurts indexing, so it
// stays HIDDEN by default. Flip to true once pages carry real facility data.
export const SHOW_FACILITIES = false;

export const NAV_LINKS = [
  { href: '/', label: 'Home' },
  { href: '/search', label: 'Search' },
  { href: '/states', label: 'States' },
  { href: '/digipin/', label: 'DIGIPIN' },
  // Phase 8.5 (11 Dec 2026): '/chhath/' nav entry removed with the past-dated page.
  { href: '/about', label: 'About' },
  { href: '/contact', label: 'Contact' },
];

export const FOOTER_LINKS = [
  { href: '/about', label: 'About Us' },
  { href: '/contact', label: 'Contact Us' },
  { href: '/privacy-policy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Use' },
  { href: '/disclaimer', label: 'Disclaimer' },
];

// Freshness dates — REAL dates only, from git history. Update ONLY when the
// thing actually changes (fake freshness = spam signal for crawlers).
// firstPublished: repo + directory first built (repo created 14 Sep 2026)
// dataVerified:   last sql/ data commit (India Post / LGD refresh)
// codeUpdated:    last src/ commit (site code + pages)
export const FRESHNESS = {
  firstPublished: '2026-09-14',
  dataVerified: '2026-09-22',
  codeUpdated: '2026-09-29',
};

// "14 September 2026" style formatter for visible <time> elements.
export function fmtDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

// ---------------------------------------------------------------------------
// Phase 8.3 (11 Dec 2026): "Last updated" comes from the REAL data timestamp,
// never from a hand-typed date. The live values are read at runtime from D1
// (seed_applied is the import log — one row per seed file, with applied_at in
// UTC); the constants below are only a fallback for the case where that read
// fails, so a page never loses its freshness line. Update them when a real
// import lands, never to look fresh.
export const DATA_STAMPS_FALLBACK = {
  states: '2026-09-17',
  districts: '2026-09-17',
  subdistricts: '2026-09-17',
  pincodes: '2026-09-17',
  villages: '2026-09-21',
  panchayats: '',
} as const;

// A D1 stamp ('2026-09-17 05:11:45', UTC) -> '17 September 2026' in IST.
// Date-only display: the reader needs the day the data changed, not the clock.
export function fmtStamp(stamp?: string | null): string {
  const s = (stamp || '').trim();
  if (!s) return '';
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata',
  });
}

// Newest of two date strings ('YYYY-MM-DD' or a full D1 stamp). Empty loses.
export function newestStamp(...stamps: (string | null | undefined)[]): string {
  const clean = stamps.map((x) => (x || '').trim()).filter(Boolean).sort();
  return clean.length ? clean[clean.length - 1] : '';
}
