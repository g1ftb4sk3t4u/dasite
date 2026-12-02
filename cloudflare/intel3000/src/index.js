import { handleCyberdash } from './cyberdash.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/cyberdash/")) return handleCyberdash(request, env, ctx);
    if (url.pathname === "/api/status") {
      return Response.json({ ok: true, app: "Intel Terminal 3000 Frontend", platform: "Cloudflare Workers" });
    }
    return env.ASSETS.fetch(request);
  }
};
