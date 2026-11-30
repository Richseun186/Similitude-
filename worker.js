'use strict';

/**
 * Cloudflare Worker entry point.
 *
 *  - /api/*  -> JSON API (routes/handlers from src/api.js) on Cloudflare D1
 *  - everything else -> static assets from ./public (SPA fallback)
 *
 * wrangler.toml runs this Worker first only for /api/* so static asset
 * requests are served directly by the edge without a Worker invocation.
 */

import { routes, matchPath, handlers } from './src/api.js';
import { getUserByToken, tokenFromRequest } from './src/auth.js';
import { seedDatabase } from './src/seed.js';

const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

async function readJson(request) {
  if (!['POST', 'PUT', 'PATCH'].includes(request.method)) return {};
  try {
    const text = await request.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/health') {
      return json(200, { ok: true, service: 'school-result-management-system' });
    }

    if (pathname.startsWith('/api/')) {
      // One-time database seeding, guarded by the SEED_TOKEN secret/variable.
      if (pathname === '/api/dev/seed') {
        if (request.method !== 'POST') return json(405, { error: 'Use POST to seed.' });
        const provided = request.headers.get('x-seed-token');
        if (!env.SEED_TOKEN || provided !== env.SEED_TOKEN) {
          return json(403, { error: 'Seeding is disabled or the token is invalid.' });
        }
        try {
          const force = url.searchParams.get('force') === '1';
          return json(200, await seedDatabase(env, { force }));
        } catch (err) {
          console.error('[seed]', err);
          return json(500, { error: 'Seeding failed.', detail: String(err && err.message ? err.message : err) });
        }
      }

      for (const [method, pattern, roles, handlerName] of routes) {
        const params = matchPath(pattern, pathname);
        if (params === null || method !== request.method) continue;

        const query = Object.fromEntries(url.searchParams.entries());
        const token = tokenFromRequest(request);
        const user = await getUserByToken(env, token);

        if (roles) {
          if (!user) return json(401, { error: 'Not authenticated. Please log in.' });
          if (!roles.includes(user.role)) return json(403, { error: 'You are not allowed to perform this action.' });
        }

        const body = await readJson(request);

        // Brute-force protection: throttle repeated login attempts (per username).
        if (handlerName === 'login' && env.LOGIN_RATE_LIMITER) {
          const key = String((body && body.username) || '').trim().toLowerCase() || 'anonymous';
          const { success } = await env.LOGIN_RATE_LIMITER.limit({ key });
          if (!success) {
            return json(429, { error: 'Too many login attempts. Please wait a minute and try again.' });
          }
        }

        // Force a password change: accounts flagged must_change_password may only
        // reach the endpoints needed to inspect themselves, log out, or change it.
        if (user && user.must_change_password) {
          const allowed = ['me', 'changePassword', 'logout'];
          if (!allowed.includes(handlerName)) {
            return json(403, { error: 'You must change your password before continuing.', mustChangePassword: true });
          }
        }

        try {
          return await handlers[handlerName]({ env, params, query, body, user, token });
        } catch (err) {
          console.error(`[api] ${request.method} ${pathname} ->`, err);
          return json(500, { error: 'Internal server error.' });
        }
      }
      return json(404, { error: 'Endpoint not found.' });
    }

    // Static assets + SPA fallback (also reachable when run_worker_first is off).
    return env.ASSETS.fetch(request);
  },
};
