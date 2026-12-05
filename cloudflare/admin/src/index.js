// maslulim-admin: the admin of the offer pages, behind Cloudflare Access.
//
// Cloudflare Access sits in front of this whole Worker and logs people in with a one-time
// code sent to their email. Every request still carries Access's signed token
// (Cf-Access-Jwt-Assertion); it is verified here, and its email must be in offer_admins.
// Without ACCESS_TEAM_DOMAIN and ACCESS_AUD configured, nothing is served (fails closed).
//
// Pages:  /admin/ (the admin app), /lib/render.js (shared with the public site, for preview).
// API:    /api/* (JSON). Writes must come from this origin.

import indexHtml from '../../../public/admin/index.html';
import adminCss from '../../../public/admin/admin.css';
import adminJs from '../../../public/admin/admin.js';
import renderJs from '../../../public/lib/render.js';

const STATIC = {
  '/admin/': [indexHtml, 'text/html; charset=utf-8'],
  '/admin/admin.css': [adminCss, 'text/css; charset=utf-8'],
  '/admin/admin.js': [adminJs, 'text/javascript; charset=utf-8'],
  '/lib/render.js': [renderJs, 'text/javascript; charset=utf-8'],
};

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MEDIA_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const MAX_MEDIA = 15 * 1024 * 1024;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const security = {
      'x-robots-tag': 'noindex, nofollow',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    };
    try {
      const email = await accessEmail(request, env);
      if (!email) return new Response('Not allowed', { status: 403, headers: security });

      if (url.pathname === '/' || url.pathname === '/admin') return Response.redirect(`${url.origin}/admin/`, 302);
      if (url.pathname.startsWith('/icons/') || url.pathname.startsWith('/assets/')) {
        return Response.redirect(`${env.PUBLIC_ORIGIN}${url.pathname}${url.search}`, 302);
      }
      if (STATIC[url.pathname] && request.method === 'GET') {
        const [body, type] = STATIC[url.pathname];
        return new Response(body, { headers: { ...security, 'content-type': type } });
      }
      if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404, headers: security });

      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        return json({ error: 'cross-origin request refused' }, 403);
      }
      const admin = await env.DB.prepare('select email from offer_admins where email = ?1').bind(email).first();
      if (url.pathname === '/api/me') {
        if (admin) await env.DB.prepare(`update offer_admins set last_seen_at = ${NOW} where email = ?1`).bind(email).run();
        return json({ email, admin: !!admin, publicOrigin: env.PUBLIC_ORIGIN, logoutUrl: '/cdn-cgi/access/logout' });
      }
      if (!admin) return json({ error: 'not allowed' }, 403);
      return await api(request, env, url, email);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(JSON.stringify({ event: 'maslulim-admin.error', path: url.pathname, message: error.message }));
      return json({ error: 'server error' }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const parse = (text) => {
  try { return JSON.parse(text); } catch { return {}; }
};
const pageOut = (r) => r && { ...r, content: parse(r.content), is_public: !!r.is_public };
const siteOut = (r) => r && { ...r, content: parse(r.content) };
const linkOut = (r) => r && {
  id: r.id, token: r.token, page_id: r.page_id, client_name: r.client_name, note: r.note,
  expires_at: r.expires_at, revoked_at: r.revoked_at, open_count: r.open_count,
  first_opened_at: r.first_opened_at, last_opened_at: r.last_opened_at, created_at: r.created_at,
  offer_pages: { slug: r.page_slug, title: r.page_title },
};
const LINK_SELECT = `select l.*, p.slug as page_slug, p.title as page_title
  from offer_links l join offer_pages p on p.id = l.page_id`;

async function body(request) {
  const text = await request.text();
  if (text.length > 2_000_000) throw new HttpError(413, 'too large');
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* fall through */ }
  throw new HttpError(400, 'invalid JSON');
}
const iso = (v) => {
  if (v == null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'invalid date');
  return d.toISOString();
};
const contentText = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'invalid content');
  return JSON.stringify(v);
};
function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function api(request, env, url, email) {
  const db = env.DB;
  const m = request.method;
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const [res, id] = parts;

  if (res === 'state' && m === 'GET') {
    const [pages, site, links] = await db.batch([
      db.prepare('select * from offer_pages order by sort_order, created_at'),
      db.prepare('select * from offer_site where id = 1'),
      db.prepare(`${LINK_SELECT} order by l.created_at desc`),
    ]);
    return json({
      pages: pages.results.map(pageOut),
      site: siteOut(site.results[0]) || { id: 1, content: {}, updated_at: null },
      links: links.results.map(linkOut),
    });
  }

  if (res === 'pages') {
    if (m === 'POST' && !id) {
      const b = await body(request);
      const slug = String(b.slug || '').trim().toLowerCase();
      if (!SLUG_RE.test(slug)) throw new HttpError(400, 'invalid slug');
      const newId = crypto.randomUUID();
      await insertOrConflict(db.prepare(
        `insert into offer_pages (id, slug, title, content, is_public, sort_order, updated_by)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      ).bind(newId, slug, String(b.title ?? ''), contentText(b.content ?? {}), b.is_public ? 1 : 0, Number(b.sort_order) || 0, email));
      return json(pageOut(await db.prepare('select * from offer_pages where id = ?1').bind(newId).first()));
    }
    if (m === 'PATCH' && id) {
      // Saves only if nobody saved since this copy was loaded (expected_updated_at).
      const b = await body(request);
      const slug = String(b.slug || '').trim().toLowerCase();
      if (!SLUG_RE.test(slug)) throw new HttpError(400, 'invalid slug');
      const r = await insertOrConflict(db.prepare(
        `update offer_pages set content = ?1, title = ?2, slug = ?3, is_public = ?4,
                updated_at = ${NOW}, updated_by = ?5
          where id = ?6 and updated_at = ?7`,
      ).bind(contentText(b.content), String(b.title ?? ''), slug, b.is_public ? 1 : 0, email, id, String(b.expected_updated_at ?? '')));
      if (!r.meta.changes) return json([]);
      return json([pageOut(await db.prepare('select * from offer_pages where id = ?1').bind(id).first())]);
    }
    if (m === 'DELETE' && id) {
      await db.prepare('delete from offer_pages where id = ?1').bind(id).run();
      return json({ ok: true });
    }
  }

  if (res === 'site' && m === 'PUT') {
    const b = await body(request);
    const content = contentText(b.content);
    let r;
    if (b.expected_updated_at) {
      r = await db.prepare(
        `update offer_site set content = ?1, updated_at = ${NOW}, updated_by = ?2 where id = 1 and updated_at = ?3`,
      ).bind(content, email, String(b.expected_updated_at)).run();
    } else {
      r = await db.prepare(
        `insert into offer_site (id, content, updated_by) values (1, ?1, ?2) on conflict (id) do nothing`,
      ).bind(content, email).run();
    }
    if (!r.meta.changes) return json([]);
    return json([siteOut(await db.prepare('select * from offer_site where id = 1').first())]);
  }

  if (res === 'links') {
    if (m === 'POST' && !id) {
      const b = await body(request);
      const newId = crypto.randomUUID();
      await insertOrConflict(db.prepare(
        `insert into offer_links (id, token, page_id, client_name, note, expires_at, created_by)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      ).bind(newId, newToken(), String(b.page_id || ''), String(b.client_name ?? '').slice(0, 200),
        String(b.note ?? '').slice(0, 1000), iso(b.expires_at), email));
      return json(linkOut(await db.prepare(`${LINK_SELECT} where l.id = ?1`).bind(newId).first()));
    }
    if (m === 'PATCH' && id) {
      const b = await body(request);
      const sets = [];
      const vals = [];
      for (const k of ['expires_at', 'revoked_at']) {
        if (k in b) { vals.push(iso(b[k])); sets.push(`${k} = ?${vals.length}`); }
      }
      if (!sets.length) throw new HttpError(400, 'nothing to update');
      vals.push(id);
      await db.prepare(`update offer_links set ${sets.join(', ')} where id = ?${vals.length}`).bind(...vals).run();
      const row = await db.prepare(`${LINK_SELECT} where l.id = ?1`).bind(id).first();
      if (!row) throw new HttpError(404, 'not found');
      return json(linkOut(row));
    }
    if (m === 'DELETE' && id) {
      await db.prepare('delete from offer_links where id = ?1').bind(id).run();
      return json({ ok: true });
    }
  }

  if (res === 'history' && m === 'GET') {
    const kind = url.searchParams.get('kind') === 'site' ? 'site' : 'page';
    const pageId = url.searchParams.get('page_id');
    const rows = kind === 'site'
      ? await db.prepare(`select id, saved_at, title, content from offer_history where kind = 'site' and page_id is null
                          order by saved_at desc, id desc limit 40`).all()
      : await db.prepare(`select id, saved_at, title, content from offer_history where kind = 'page' and page_id = ?1
                          order by saved_at desc, id desc limit 40`).bind(pageId).all();
    return json(rows.results.map((r) => ({ ...r, content: parse(r.content) })));
  }

  if (res === 'admins') {
    if (m === 'GET' && !id) {
      const rows = await db.prepare('select email, created_at as added_at, last_seen_at from offer_admins order by created_at').all();
      return json(rows.results);
    }
    if (m === 'POST' && !id) {
      const b = await body(request);
      const e = String(b.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(e) || e.length > 320) throw new HttpError(400, 'invalid email');
      await insertOrConflict(db.prepare('insert into offer_admins (email) values (?1)').bind(e));
      return json({ ok: true });
    }
    if (m === 'DELETE' && id) {
      const e = decodeURIComponent(id).toLowerCase();
      if (e === email) throw new HttpError(400, 'you cannot remove yourself');
      await db.prepare('delete from offer_admins where email = ?1').bind(e).run();
      return json({ ok: true });
    }
  }

  if (res === 'media' && m === 'PUT') {
    const type = (request.headers.get('content-type') || '').split(';')[0].trim();
    const ext = MEDIA_TYPES[type];
    if (!ext) throw new HttpError(415, 'unsupported image type');
    const key = parts.slice(1).map(decodeURIComponent).join('/');
    if (!/^uploads\/\d{4}-\d{2}-\d{2}\/[a-z0-9-]+\.(jpg|png|webp|gif)$/.test(key) || !key.endsWith('.' + ext)) {
      throw new HttpError(400, 'invalid path');
    }
    const size = Number(request.headers.get('content-length') || 0);
    if (!size || size > MAX_MEDIA) throw new HttpError(413, 'image too large');
    const done = await env.MEDIA.put(key, request.body, {
      httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
      onlyIf: { etagDoesNotMatch: '*' }, // never overwrite
    });
    if (!done) throw new HttpError(409, 'already exists');
    return json({ url: `${env.PUBLIC_ORIGIN}/media/${key}` });
  }

  throw new HttpError(404, 'not found');
}

async function insertOrConflict(stmt) {
  try {
    return await stmt.run();
  } catch (e) {
    if (/UNIQUE constraint failed: offer_pages\.slug/.test(e.message)) throw new HttpError(409, 'הכתובת כבר בשימוש בדף אחר');
    if (/UNIQUE constraint failed: offer_admins/.test(e.message)) throw new HttpError(409, 'כבר ברשימה');
    if (/constraint/i.test(e.message)) throw new HttpError(400, 'invalid value');
    throw e;
  }
}

// ── Cloudflare Access token ────────────────────────────────────────
let jwks = { keys: null, at: 0 };

export async function accessEmail(request, env) {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  const header = JSON.parse(b64text(h));
  const payload = JSON.parse(b64text(p));
  if (header.alg !== 'RS256') return null;
  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const team = env.ACCESS_TEAM_DOMAIN.replace(/\/+$/, '');
  if (!auds.includes(env.ACCESS_AUD) || payload.iss !== team || !(payload.exp > now) || (payload.nbf && payload.nbf > now + 60)) return null;
  const key = await accessKey(team, header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64bytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok || typeof payload.email !== 'string') return null;
  return payload.email.toLowerCase();
}

async function accessKey(team, kid) {
  if (!jwks.keys || Date.now() - jwks.at > 3600_000 || !jwks.keys.find((k) => k.kid === kid)) {
    const r = await fetch(`${team}/cdn-cgi/access/certs`);
    if (!r.ok) return null;
    jwks = { keys: (await r.json()).keys || [], at: Date.now() };
  }
  const jwk = jwks.keys.find((k) => k.kid === kid);
  if (!jwk) return null;
  return crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}

const b64bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const b64text = (s) => new TextDecoder().decode(b64bytes(s));

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}
