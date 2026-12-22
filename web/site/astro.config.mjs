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
  integrations: [sitemap()],
  vite: {
    build: { assetsInlineLimit: 0 },
  },
});
