#!/usr/bin/env node
/**
 * Bing Webmaster data pull, restricted to verified public production Pages sites.
 * Allowlist is generated from the existing Notion 01 Projects & Sites registry.
 * Never print the API key or request URL.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KEY = process.env.BING_WEBMASTER_API_KEY;
const BASE = "https://ssl.bing.com/webmaster/api.svc/json";
const OUT = "bing-data.json";
const CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../config/verified-public-sites.json");
const MAX_QUERY_ROWS = 200;

function fail(message) {
  throw new Error(message);
}

function normalizeHost(value) {
  try {
    const raw = String(value || "").trim();
    if (!raw) return null;
    const parsed = new URL(raw.includes("://") ? raw : "https://" + raw);
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function loadAllowlist() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch {
    fail("Verified public-site allowlist missing or invalid.");
  }
  if (!config || config.schema_version !== 1 || !Array.isArray(config.sites) || config.sites.length < 50) {
    fail("Verified public-site allowlist failed structural validation.");
  }
  const byHost = new Map();
  for (const site of config.sites) {
    const host = normalizeHost(site.hostname || site.url);
    if (!host || !site.name || !site.url || !site.repo) {
      fail("Verified public-site allowlist contains an invalid entry.");
    }
    if (byHost.has(host)) fail("Verified public-site allowlist contains duplicate hostnames.");
    byHost.set(host, { name: site.name, url: site.url, repo: site.repo, hostname: host });
  }
  return { config, byHost };
}

async function api(method, params = {}) {
  const query = new URLSearchParams({ apikey: KEY, ...params }).toString();
  // 29 Dec 2026 health pass: the daily pull failed once with HTTP 400 from
  // GetRankAndTrafficStats after 30 straight green runs, with no repo change
  // behind it — the Bing endpoint is flaky. One retry, 3 s apart, same call;
  // a real 400 still fails the run with the same message. No secret is logged.
  let response = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    response = await fetch(BASE + "/" + method + "?" + query, {
      headers: { Accept: "application/json" }
    });
    if (response.ok) break;
    if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  if (!response.ok) fail(method + " failed with HTTP " + response.status + ".");
  let payload;
  try {
    payload = await response.json();
  } catch {
    fail(method + " returned invalid JSON.");
  }
  const data = payload && Object.prototype.hasOwnProperty.call(payload, "d") ? payload.d : payload;
  if (data === null || data === undefined) fail(method + " returned no data.");
  return data;
}

async function main() {
  if (!KEY) fail("BING_WEBMASTER_API_KEY is not configured; refusing a false-green run.");
  const { config, byHost } = loadAllowlist();

  const sourceSites = await api("GetUserSites");
  if (!Array.isArray(sourceSites) || sourceSites.length === 0) {
    fail("Bing GetUserSites returned an empty or invalid site list.");
  }

  const seen = new Set();
  const matched = [];
  for (const site of sourceSites) {
    const rawUrl = site && (site.Url || site.url);
    const host = normalizeHost(rawUrl);
    if (!host || !byHost.has(host) || seen.has(host)) continue;
    seen.add(host);
    matched.push({ apiUrl: rawUrl, approved: byHost.get(host) });
  }
  if (matched.length === 0) {
    fail("No Bing properties matched the verified public-production allowlist.");
  }

  const output = {
    generated_at: new Date().toISOString(),
    timezone: "UTC",
    source: "Bing Webmaster API",
    allowlist_source: config.source,
    allowlist_generated_at_utc: config.generated_at_utc,
    selection: "verified-public-production-only",
    bing_property_count: sourceSites.length,
    public_site_count: matched.length,
    excluded_property_count: sourceSites.length - matched.length,
    records_with_data: 0,
    empty_data_site_count: 0,
    sites: []
  };

  for (const match of matched) {
    const queriesRaw = await api("GetQueryStats", { siteUrl: match.apiUrl });
    const dailyRaw = await api("GetRankAndTrafficStats", { siteUrl: match.apiUrl });
    if (!Array.isArray(queriesRaw) || !Array.isArray(dailyRaw)) {
      fail("Bing returned an invalid query or daily series for an approved site.");
    }
    const queries = queriesRaw.slice(0, MAX_QUERY_ROWS);
    const daily = dailyRaw;
    if (queries.length || daily.length) output.records_with_data++;
    else output.empty_data_site_count++;

    output.sites.push({
      site: match.approved.url,
      name: match.approved.name,
      hostname: match.approved.hostname,
      repository: match.approved.repo,
      queries,
      daily
    });
  }

  if (output.records_with_data === 0) {
    fail("Bing returned no query or daily rows for any approved public site.");
  }

  const temporary = OUT + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(output, null, 2));
  fs.renameSync(temporary, OUT);

  console.log("Bing pull complete: public sites=" + output.public_site_count +
    ", excluded properties=" + output.excluded_property_count +
    ", sites with data=" + output.records_with_data +
    ", sites with empty series=" + output.empty_data_site_count + ".");
}

main().catch(error => {
  // Errors are explicit, but secrets, request URLs and credential values are never logged.
  console.error("BING_PULL_FAILED: " + String(error.message || "Unexpected error").slice(0, 220));
  process.exitCode = 1;
});
