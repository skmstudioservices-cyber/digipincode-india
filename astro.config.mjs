import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: 'server', // SSR + selective prerender (hybrid)
  adapter: cloudflare({
    platformProxy: { enabled: true },
    // No Astro <Image>/astro:assets use on this site (checked 11 Dec 2026):
    // every image is a static file in public/. `passthrough` keeps that exactly
    // as it was under adapter 12 and drops the IMAGES binding the adapter
    // otherwise auto-adds (adapter 14 defaults to `cloudflare-binding`).
    imageService: 'passthrough',
  }),
  // The site has no Astro session use (checked 11 Dec 2026 — no Astro.session
  // anywhere in src/). Adapter 14 auto-enables a SESSION KV binding otherwise,
  // which would need a KV namespace that does not exist for this Worker.
  session: false,
  // Tailwind v4 through the official Vite plugin (phase 6.2). The entry is
  // src/styles/tailwind.css, imported once in src/layouts/Base.astro.
  vite: {
    plugins: [tailwindcss()],
  },
  site: 'https://digipincode.india-in.workers.dev',
});
