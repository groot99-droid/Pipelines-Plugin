// robots.txt follows the same switch as the "noindex" tag in layouts/Base.astro:
// only a build with PUBLIC_INDEXABLE set to exactly "true" lets search engines in.
// The /lab/ pages are not named here: a crawler kept away from them would never read their own "noindex".
import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ site }) => {
  const open = import.meta.env.PUBLIC_INDEXABLE === 'true';
  const lines = open
    ? ['User-agent: *', 'Allow: /', '', `Sitemap: ${new URL('/sitemap-index.xml', site).href}`]
    : ['User-agent: *', 'Disallow: /'];
  return new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
