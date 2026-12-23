// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// SITE_URL is the public address of this build (staging or production).
// MEDIA_BASE is where stills, clips and models are served from; pages read it
// through import.meta.env.PUBLIC_MEDIA_BASE.
const site = process.env.SITE_URL || 'http://localhost:4321';

export default defineConfig({
  site,
  output: 'static',
  trailingSlash: 'always',
  build: { format: 'directory' },
  integrations: [
    // Lab pages and the not-found page are never listed.
    sitemap({
      filter: (page) =>
        !/\/lab\//.test(page) &&
        !/\/404\/?$/.test(page) &&
        // Short addresses that only forward to a place on the Scenes front.
        !/\/scenes\/(esc|lot|wdi|itn|sets)\/?$/.test(page),
    }),
  ],
  vite: {
    build: { assetsInlineLimit: 0 },
  },
});
