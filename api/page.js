// Renders an offer page: /<slug>?k=<client link token>
// The token is checked by the maslulim-api Worker (Cloudflare D1, cloudflare/api), so
// expired/revoked links never receive the page content.
import { renderOffer, renderExpired } from '../public/lib/render.js';

const OFFER_API = (process.env.OFFER_API_URL || 'https://maslulim-api.ccon-app.workers.dev').replace(/\/+$/, '');

// Link-preview fetchers (WhatsApp etc.) should not count as the client opening the link.
const BOT_UA = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|skype|linkedin|twitter|embedly|vercel|curl|wget|headless/i;

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const slug = (url.searchParams.get('slug') || '').toLowerCase().slice(0, 64);
  const token = (url.searchParams.get('k') || '').slice(0, 64);
  const ua = req.headers['user-agent'] || '';

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');

  let data;
  try {
    const q = new URLSearchParams({ slug, track: BOT_UA.test(ua) ? '0' : '1' });
    if (token) q.set('k', token);
    const r = await fetch(`${OFFER_API}/v1/offer?${q}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`offer ${r.status}`);
    data = await r.json();
  } catch (err) {
    console.error(err);
    res.statusCode = 503;
    res.end('<!doctype html><meta charset="utf-8"><title>שגיאה זמנית</title><body style="font-family:sans-serif;text-align:center;padding:80px 20px;direction:rtl">הדף אינו זמין כרגע, נסו שוב בעוד רגע.</body>');
    return;
  }

  if (data && data.status === 'ok') {
    res.statusCode = 200;
    res.end(renderOffer({ site: data.site || {}, page: data.page || {} }));
  } else {
    res.statusCode = data && data.status === 'not_found' ? 404 : 410;
    res.end(renderExpired({ site: (data && data.site) || {} }));
  }
}
