export const prerender = false;
export async function GET({ locals, url }: any) {
  const env: any = (locals as any)?.runtime?.env || {};
  const out: any = { hasEnv: !!env, keys: Object.keys(env).slice(0, 40), hasAssets: !!env.ASSETS, assetsType: typeof env.ASSETS, hasFetch: typeof env?.ASSETS?.fetch };
  const target = new URL('/data/search/p-11.json', new URL(url).origin).toString();
  try {
    const r1 = await env.ASSETS.fetch(new Request(target));
    out.assetsFetch = { status: r1.status, ct: r1.headers.get('content-type') };
  } catch (e: any) { out.assetsFetch = { error: String(e && e.message || e) }; }
  try {
    const r2 = await fetch(target);
    out.globalFetch = { status: r2.status, ct: r2.headers.get('content-type') };
  } catch (e: any) { out.globalFetch = { error: String(e && e.message || e) }; }
  return new Response(JSON.stringify(out, null, 2), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
