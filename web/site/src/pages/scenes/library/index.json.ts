// The slim index the library page fetches after it has loaded. Made from the snapshot at build time.
import type { APIRoute } from 'astro';
import { PACKED } from '../../../components/scenes/library.ts';
export const GET: APIRoute = () => new Response(JSON.stringify(PACKED), { headers: { 'content-type': 'application/json; charset=utf-8' } });
