// lib/db.ts — D1 query helpers
import type { D1Database } from '@cloudflare/workers-types';
import { DATA_STAMPS_FALLBACK } from '../config/site';

type DB = D1Database;

// ---------------------------------------------------------------------------
// withRetry: transient D1 read errors (intermittent HTTP 500s observed on
// SSR pages since 21 Sep 2026) recover on a second attempt — re-fetches of
// failing URLs succeed moments later. We retry twice with a short backoff,
// then rethrow so real errors still surface.
// Exported: sitemap.xml.ts and other endpoints wrap their queries in it too.
// ---------------------------------------------------------------------------
export async function withRetry<T>(op: () => Promise<T>, tries = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await op();
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) {
        await new Promise((r) => setTimeout(r, 150 * (i + 1) * (i + 1)));
      }
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Phase 8.3 (11 Dec 2026) — real data stamps per section.
//
// "Last updated" must come from the data itself, not from a date typed into a
// config file. seed_applied IS the import log: one row per seed file with the
// UTC applied_at. The newest applied_at per file prefix is the real date that
// section's data last changed (01 states, 02 districts, 03 sub-districts,
// 04 pincodes, 05 villages, 06 LGD panchayats).
//
// Cost: ONE aggregate statement returning ONE row, over a 55-row table, memoised
// per isolate for 6 hours. A cold isolate reads 55 rows once — never per page.
// Any failure returns the documented fallback so a page never loses the line.
export type DataStamps = {
  states: string; districts: string; subdistricts: string;
  pincodes: string; villages: string; panchayats: string;
};

let _stamps: { at: number; v: DataStamps } | null = null;
const STAMPS_TTL_MS = 6 * 60 * 60 * 1000;

export async function getDataStamps(db: DB): Promise<DataStamps> {
  const now = Date.now();
  if (_stamps && now - _stamps.at < STAMPS_TTL_MS) return _stamps.v;
  try {
    const r: any = await withRetry(() =>
      db.prepare(`
        SELECT MAX(CASE WHEN file LIKE '01-%' THEN applied_at END) AS states,
               MAX(CASE WHEN file LIKE '02-%' THEN applied_at END) AS districts,
               MAX(CASE WHEN file LIKE '03-%' THEN applied_at END) AS subdistricts,
               MAX(CASE WHEN file LIKE '04-%' THEN applied_at END) AS pincodes,
               MAX(CASE WHEN file LIKE '05-%' THEN applied_at END) AS villages,
               MAX(CASE WHEN file LIKE '06-%' THEN applied_at END) AS panchayats
        FROM seed_applied
      `).first()
    );
    const v: DataStamps = {
      states: r?.states || DATA_STAMPS_FALLBACK.states,
      districts: r?.districts || DATA_STAMPS_FALLBACK.districts,
      subdistricts: r?.subdistricts || DATA_STAMPS_FALLBACK.subdistricts,
      pincodes: r?.pincodes || DATA_STAMPS_FALLBACK.pincodes,
      villages: r?.villages || DATA_STAMPS_FALLBACK.villages,
      panchayats: r?.panchayats || DATA_STAMPS_FALLBACK.panchayats,
    };
    _stamps = { at: now, v };
    return v;
  } catch {
    return { ...DATA_STAMPS_FALLBACK };
  }
}

export async function getStates(db: DB) {
  const { results } = await withRetry(() => db.prepare('SELECT * FROM states ORDER BY name').all());
  return results;
}

export async function getStateBySlug(db: DB, slug: string) {
  return withRetry(() => db.prepare('SELECT * FROM states WHERE slug = ?').bind(slug).first());
}

export async function getDistrictsByState(db: DB, stateId: number) {
  const { results } = await withRetry(() =>
    db.prepare('SELECT * FROM districts WHERE state_id = ? ORDER BY name').bind(stateId).all()
  );
  return results;
}

export async function getDistrictBySlug(db: DB, stateId: number, slug: string) {
  return withRetry(() =>
    db.prepare('SELECT * FROM districts WHERE state_id = ? AND slug = ?').bind(stateId, slug).first()
  );
}

export async function getSubDistricts(db: DB, districtId: number) {
  const { results } = await withRetry(() =>
    db.prepare('SELECT * FROM sub_districts WHERE district_id = ? ORDER BY name').bind(districtId).all()
  );
  return results;
}

export async function getSubDistrictBySlug(db: DB, districtId: number, slug: string) {
  return withRetry(() =>
    db.prepare('SELECT * FROM sub_districts WHERE district_id = ? AND slug = ?').bind(districtId, slug).first()
  );
}

export async function getVillages(db: DB, subDistrictId: number) {
  const { results } = await withRetry(() =>
    db.prepare('SELECT * FROM villages WHERE sub_district_id = ? ORDER BY name').bind(subDistrictId).all()
  );
  return results;
}

export async function getPincode(db: DB, pincode: string) {
  return withRetry(() =>
    db.prepare(`
    SELECT p.*, s.name AS state_name, s.slug AS state_slug,
           d.name AS district_name, d.slug AS district_slug
    FROM pincodes p
    JOIN states s ON s.id = p.state_id
    JOIN districts d ON d.id = p.district_id
    WHERE p.pincode = ?
  `).bind(pincode).first()
  );
}

// Phase 8.1 (11 Dec 2026): a pincode page must name its villages AND the tehsil
// each one sits in. villages carries sub_district_id only, so the name/slug came
// back undefined and every village link rendered with an empty tehsil segment.
// LEFT JOIN on the sub_districts primary key = one index read per village row
// (a pincode holds 1-60 villages), no scan, no extra statement.
export async function getVillagesByPincode(db: DB, pincode: string) {
  const { results } = await withRetry(() =>
    db.prepare(`SELECT v.*, sd.name AS sub_district_name, sd.slug AS sub_district_slug
      FROM villages v LEFT JOIN sub_districts sd ON sd.id = v.sub_district_id
      WHERE v.pincode = ? ORDER BY v.name`).bind(pincode).all()
  );
  return results;
}

// 3 Nov 2026 (D1 read audit): lgd_panchayats is EMPTY (0 rows) yet this join ran
// 4,051x/day and read 369,032 rows to return nothing — 15% of all reads.
// Probe once per isolate and skip the join entirely while the table is empty.
// If the table is ever populated, fresh isolates pick it up automatically.
let _panchayatTableEmpty: boolean | null = null;

export async function getPanchayatsByPincode(db: DB, pincode: string) {
  if (_panchayatTableEmpty === true) return [];
  if (_panchayatTableEmpty === null) {
    try {
      const probe = await withRetry(() =>
        db.prepare('SELECT 1 AS x FROM lgd_panchayats LIMIT 1').first()
      );
      _panchayatTableEmpty = !probe;
      if (_panchayatTableEmpty) return [];
    } catch {
      // probe failed — fall through to the real query rather than hide data
    }
  }
  const { results } = await withRetry(() =>
    db.prepare(`
    SELECT DISTINCT l.* FROM lgd_panchayats l
    JOIN villages v ON v.lgd_code = l.lgd_code
    WHERE v.pincode = ?
  `).bind(pincode).all()
  );
  return results;
}

export async function getVillageBySlug(db: DB, slug: string) {
  return withRetry(() =>
    db.prepare(`
    SELECT v.*, s.name AS state_name, s.slug AS state_slug,
           d.name AS district_name, d.slug AS district_slug,
           sd.name AS sub_district_name, sd.slug AS sub_district_slug
    FROM villages v
    LEFT JOIN sub_districts sd ON sd.id = v.sub_district_id
    LEFT JOIN districts d ON d.id = sd.district_id
    LEFT JOIN states s ON s.id = d.state_id
    WHERE v.slug = ?
  `).bind(slug).first()
  );
}

export async function getPanchayatByVillage(db: DB, lgdCode: string) {
  if (!lgdCode) return null;
  return withRetry(() => db.prepare('SELECT * FROM lgd_panchayats WHERE lgd_code = ?').bind(lgdCode).first());
}

export async function getPanchayatByCode(db: DB, lgdCode: string) {
  return withRetry(() => db.prepare('SELECT * FROM lgd_panchayats WHERE lgd_code = ?').bind(lgdCode).first());
}

export async function getVillagesByPanchayat(db: DB, lgdCode: string) {
  const { results } = await withRetry(() =>
    db.prepare('SELECT * FROM villages WHERE lgd_code = ? ORDER BY name').bind(lgdCode).all()
  );
  return results;
}

// Hierarchy helpers (thick content) — full state › district › tehsil context for a village
export async function getVillageHierarchy(db: DB, subDistrictId: number) {
  if (!subDistrictId) return null;
  return withRetry(() =>
    db.prepare(`
    SELECT sd.name AS sd_name, sd.slug AS sd_slug,
           d.id AS district_id, d.name AS district_name, d.slug AS district_slug,
           s.id AS state_id, s.name AS state_name, s.slug AS state_slug
    FROM sub_districts sd
    JOIN districts d ON d.id = sd.district_id
    JOIN states s ON s.id = d.state_id
    WHERE sd.id = ?
  `).bind(subDistrictId).first()
  );
}

export async function getSiblingVillages(db: DB, subDistrictId: number, excludeSlug: string, limit = 12) {
  const { results } = await withRetry(() =>
    db.prepare(`
    SELECT name, slug, pincode, population FROM villages
    WHERE sub_district_id = ? AND slug != ?
    ORDER BY population DESC, name LIMIT ?
  `).bind(subDistrictId, excludeSlug, limit).all()
  );
  return results;
}

export async function getSubdistrictVillageStats(db: DB, subDistrictId: number) {
  if (!subDistrictId) return null;
  return withRetry(() =>
    db.prepare(`
    SELECT COUNT(*) AS village_count, SUM(population) AS total_population
    FROM villages WHERE sub_district_id = ?
  `).bind(subDistrictId).first()
  );
}

// District-level thick content (scoped queries — safe for D1 free tier)
export async function getSubdistrictCountsByState(db: DB, stateId: number) {
  const { results } = await withRetry(() =>
    db.prepare(`
    SELECT district_id, COUNT(*) AS sd_count FROM sub_districts
    WHERE district_id IN (SELECT id FROM districts WHERE state_id = ?)
    GROUP BY district_id
  `).bind(stateId).all()
  );
  return results;
}

export async function getDistrictVillageStats(db: DB, districtId: number) {
  return withRetry(() =>
    db.prepare(`
    SELECT COUNT(*) AS village_count, SUM(v.population) AS total_population
    FROM villages v JOIN sub_districts sd ON sd.id = v.sub_district_id
    WHERE sd.district_id = ?
  `).bind(districtId).first()
  );
}

export async function getTopVillagesByDistrict(db: DB, districtId: number, limit = 12) {
  const { results } = await withRetry(() =>
    db.prepare(`
    SELECT v.name, v.slug, v.pincode, v.population, v.lgd_code, v.sub_district_id, sd.slug AS sub_district_slug
    FROM villages v JOIN sub_districts sd ON sd.id = v.sub_district_id
    WHERE sd.district_id = ? ORDER BY v.population DESC, v.name LIMIT ?
  `).bind(districtId, limit).all()
  );
  return results;
}

// Phase 10.3 (11 Dec 2026): every pincode office page in a district, so the district
// page can link all of them. The phase-10.3 link gate measured 11,747 pincode pages
// with no inbound internal link: tehsil pages list the pincodes their villages use, but
// an office-only pincode (and every pincode in the 361 districts with no village records
// yet) is in no tehsil list, and the district page listed no pincodes at all. One indexed
// read of ~24 rows per district page; the pincode pages it links are already rendered.
export async function getPincodesByDistrict(db: DB, districtId: number) {
  const { results } = await withRetry(() =>
    db.prepare('SELECT pincode, office_name FROM pincodes WHERE district_id = ? ORDER BY pincode').bind(districtId).all()
  );
  return results;
}

export async function searchAll(db: DB, q: string) {
  const like = `%${q}%`;
  // Hierarchy URLs (URL structure v2):
  //   /{state}/district-{d}/{tehsil|taluk}-{t}/village-{v}/pincode-{p}
  //   /{state}/district-{d}/pincode-{p}
  // Titles are RICH (name + district + state) so results never render as a
  // bare 1-word row (e.g. just the 6-digit pincode).
  const villages = await withRetry(() =>
    db.prepare(`
    SELECT (v.name || ', ' || COALESCE(d.name,'') || ', ' || COALESCE(s.name,'')) AS title,
           CASE WHEN sd.slug IS NULL OR d.slug IS NULL OR s.slug IS NULL
                THEN '/village/' || v.slug
                ELSE '/india-IN-state-' || s.slug || '-district-' || d.slug ||
                     '-subdistrict-' || sd.slug || '-tehsil-' || sd.slug ||
                     '-village-' || v.slug ||
                     (CASE WHEN v.pincode IS NULL THEN '' ELSE '-pincode-' || v.pincode END) || '/'
           END AS url
    FROM villages v
    LEFT JOIN sub_districts sd ON sd.id = v.sub_district_id
    LEFT JOIN districts d ON d.id = sd.district_id
    LEFT JOIN states s ON s.id = d.state_id
    WHERE v.name LIKE ? LIMIT 20
  `).bind(like).all()
  );

  const pincodes = await withRetry(() =>
    db.prepare(`
    SELECT (p.pincode || CASE WHEN COALESCE(p.office_name,'') = '' THEN '' ELSE ' — ' || p.office_name END || ', ' || COALESCE(d.name,'') || ', ' || COALESCE(s.name,'')) AS title,
           '/india-IN-state-' || s.slug || '-district-' || d.slug || '-pincode-' || p.pincode || '/' AS url
    FROM pincodes p
    JOIN states s ON s.id = p.state_id
    JOIN districts d ON d.id = p.district_id
    WHERE p.pincode LIKE ? OR p.office_name LIKE ? LIMIT 20
  `).bind(like, like).all()
  );

  const panchayats = await withRetry(() =>
    db.prepare(`
    SELECT (local_body_name || ' panchayat') AS title, '/panchayat/' || lgd_code AS url FROM lgd_panchayats
    WHERE local_body_name LIKE ? LIMIT 20
  `).bind(like).all()
  );

  return [...pincodes.results, ...villages.results, ...panchayats.results].slice(0, 50);
}

// ---------------------------------------------------------------------------
// probePincode — the ONLY D1 read left on /search (phase 3).
// It fires only when the static pincode shard (/data/search/p-<xy>.json) is
// missing, which is a deploy or asset fault, not a search case. It is a
// primary-key equality lookup with a hard LIMIT 1, so it reads one row and can
// never become a scan:
//   EXPLAIN QUERY PLAN
//     -> SEARCH pincodes USING INDEX sqlite_autoindex_pincodes_1 (pincode=?)
//
// No new index is created for this, on purpose. A B-tree index on
// villages(name) would cost ~384,479 row-writes — about four days of the
// account's 100,000 write/day budget — and it still could not serve the old
// `LIKE '%q%'` form, because a leading wildcard defeats every B-tree. Village
// name search is answered by the static word-prefix shards instead.
// ---------------------------------------------------------------------------
export async function probePincode(db: DB, pincode: string) {
  return withRetry(() =>
    db.prepare('SELECT pincode, office_name FROM pincodes WHERE pincode = ? LIMIT 1').bind(pincode).first()
  ) as Promise<{ pincode: string; office_name: string | null } | null>;
}
