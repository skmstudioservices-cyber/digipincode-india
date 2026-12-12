// src/lib/cf.ts — Cloudflare runtime access for Astro 6+/adapter 14.
// Astro.locals.runtime.env / .ctx were removed in Astro v6 (they now throw).
// The supported route is the `cloudflare:workers` virtual module, read inside a
// function so it resolves per request rather than at module load.
import { env as cfEnv } from 'cloudflare:workers';

/** Live Cloudflare env (bindings: DB, SEO_DB, ASSETS, ADMIN_KEY, ...). */
export function cf(): any {
  return (cfEnv as any) || {};
}

/**
 * The D1 binding for this request: the read-replication session that
 * middleware attaches to locals.DB, else the plain binding.
 */
export function dbFor(locals: any): any {
  // Phase 10.8 (12 Dec 2026) — D1-off test hook. middleware sets locals.D1_OFF
  // for the requesting monitor only (?__rung=d1off), so every read path in the
  // site behaves exactly as it would if the DB binding did not exist. The gate
  // needs that: "the site renders with D1 forcibly disabled" cannot be proved by
  // reasoning about the code, only by taking the binding away from a real request.
  if (locals?.D1_OFF) return undefined;
  return locals?.DB ?? cf()?.DB;
}

/** ExecutionContext (waitUntil / passThroughOnException) for this request. */
export function ctxFor(locals: any): any {
  return locals?.cfContext;
}
