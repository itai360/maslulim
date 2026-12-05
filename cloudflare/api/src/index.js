// maslulim-api: the public side of the offer pages (no login).
//
//   GET /v1/offer?slug=<slug>&k=<token>&track=0|1
//       What the page server (api/page.js on Vercel) renders. Same rules as the old
//       Supabase function get_offer: a valid client link (not expired, not revoked)
//       opens its page even if the slug changed; otherwise only pages marked public.
//       Answers {status: "ok"|"expired"|"not_found", site, page?, slug?, expires_at?}.
//   GET /media/<path>
//       Images uploaded in the admin (R2 bucket maslulim-media). Public, like the old
//       Supabase bucket offer-media.
//   GET /v1/health

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ code: 'method_not_allowed' }, 405);
      if (url.pathname === '/v1/health') {
        await env.DB.prepare('select 1').first();
        return json({ ok: true });
      }
      if (url.pathname === '/v1/offer') return json(await getOffer(env, url.searchParams));
      if (url.pathname.startsWith('/media/')) return media(request, env, url);
      return json({ code: 'not_found' }, 404);
    } catch (error) {
      console.error(JSON.stringify({ event: 'maslulim.error', path: url.pathname, message: error.message }));
      return json({ code: 'error' }, 500);
    }
  },
};

const parse = (text) => {
  try { return JSON.parse(text); } catch { return {}; }
};

export async function getOffer(env, params) {
  const slug = (params.get('slug') || '').toLowerCase().slice(0, 64);
  const token = (params.get('k') || '').slice(0, 64);
  const track = params.get('track') !== '0';

  const siteRow = await env.DB.prepare('select content from offer_site where id = 1').first();
  const site = siteRow ? parse(siteRow.content) : null;

  if (token) {
    const link = await env.DB.prepare(
      `select l.id, l.expires_at, p.slug, p.content
         from offer_links l join offer_pages p on p.id = l.page_id
        where l.token = ?1 and l.revoked_at is null
          and (l.expires_at is null or l.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    ).bind(token).first();
    if (link) {
      if (track) {
        await env.DB.prepare(
          `update offer_links
              set open_count = open_count + 1,
                  first_opened_at = coalesce(first_opened_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                  last_opened_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            where id = ?1`,
        ).bind(link.id).run();
      }
      return { status: 'ok', site, page: parse(link.content), slug: link.slug, expires_at: link.expires_at };
    }
  }

  const page = await env.DB.prepare('select slug, content, is_public from offer_pages where slug = ?1').bind(slug).first();
  if (!page) return { status: token ? 'expired' : 'not_found', site };
  if (page.is_public) return { status: 'ok', site, page: parse(page.content), slug: page.slug };
  return { status: 'expired', site };
}

async function media(request, env, url) {
  let key;
  try { key = decodeURIComponent(url.pathname.slice('/media/'.length)); } catch { return json({ code: 'not_found' }, 404); }
  if (!key || key.includes('..')) return json({ code: 'not_found' }, 404);
  const object = await env.MEDIA.get(key, { onlyIf: request.headers, range: request.headers });
  if (!object) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'public, max-age=31536000, immutable');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('access-control-allow-origin', '*');
  if (!('body' in object) || !object.body) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : object.body, { status: object.range ? 206 : 200, headers });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
