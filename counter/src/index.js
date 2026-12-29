// GET  /api/count               -> { count }
// POST /api/record { orderID }  -> { number, count }   (number = which dollar this one was)
//
// Every order is looked up with PayPal before it counts, so the number can't be faked.
// Settings (Cloudflare dashboard, as secrets):
//   PAYPAL_CLIENT_SECRET  from the PayPal developer dashboard (live app)
//   EARLIER_DOLLARS       real payments received before the counter existed; 0 if none.
// Until both are set, every request answers 503 and the site simply shows no counter.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

const CLIENT_ID = 'AXWeUeNiGnGt6i3UkSImVHYO14dZbk3XVyM79uq9GH92ZseT2XLonzVj_6VhpnepJfCLUgOHCCrm-fJi';

// One instance holds every counted order, so two payments can never get the same number.
export class DollarCounter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS dollars (n INTEGER PRIMARY KEY, order_id TEXT UNIQUE NOT NULL, at TEXT NOT NULL)');
  }
  count() {
    return this.ctx.storage.sql.exec('SELECT COUNT(*) AS c FROM dollars').one().c;
  }
  find(orderID) {
    const rows = this.ctx.storage.sql.exec('SELECT n FROM dollars WHERE order_id = ?', orderID).toArray();
    return rows.length ? rows[0].n : null;
  }
  add(orderID) {
    this.ctx.storage.sql.exec(
      'INSERT OR IGNORE INTO dollars (order_id, at) VALUES (?, ?)', orderID, new Date().toISOString());
    return this.find(orderID);
  }
}

const json = (data, status = 200, cache = 'no-store') =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': cache },
  });

// Asks PayPal about an order. Returns null if there is no such order, otherwise
// { paid, usd, tag }: whether it completed, how many US dollars were captured, and its custom_id.
async function lookUp(orderID, env) {
  const api = env.PAYPAL_API || 'https://api-m.paypal.com';
  const tokenRes = await fetch(api + '/v1/oauth2/token', {
    method: 'POST',
    headers: {
      authorization: 'Basic ' + btoa(CLIENT_ID + ':' + env.PAYPAL_CLIENT_SECRET),
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!tokenRes.ok) throw new Error('PayPal sign-in failed: ' + tokenRes.status);
  const { access_token } = await tokenRes.json();

  const res = await fetch(api + '/v2/checkout/orders/' + orderID, {
    headers: { authorization: 'Bearer ' + access_token },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('PayPal order lookup failed: ' + res.status);
  const order = await res.json();
  const units = order.purchase_units || [];
  const usd = units.flatMap((u) => (u.payments && u.payments.captures) || [])
    .filter((c) => c.status === 'COMPLETED' && c.amount && c.amount.currency_code === 'USD')
    .reduce((sum, c) => sum + Number(c.amount.value), 0);
  return { paid: order.status === 'COMPLETED' && usd > 0, usd, tag: (units[0] && units[0].custom_id) || '' };
}

// A real dollar sent to this site: completed, at least $1, and not a Where Life Goes purchase
async function isRealDollar(orderID, env) {
  const o = await lookUp(orderID, env);
  return !!o && o.paid && o.usd >= 1 && !o.tag.startsWith('wlg-');
}

// Payment checks for wherelifegoes.com, which uses the same PayPal app. Reachable only through a
// Cloudflare service binding, never from the internet.
export class Payments extends WorkerEntrypoint {
  async sign(orderID) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw', enc.encode(this.env.PAYPAL_CLIENT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode('wlg-report:' + orderID));
    return [...new Uint8Array(sig)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Returns an unlock code if this order paid at least $3 for the report, otherwise null
  async unlock(orderID) {
    if (!/^[A-Z0-9]{10,30}$/.test(orderID)) return null;
    const o = await lookUp(orderID, this.env);
    return o && o.paid && o.usd >= 3 && o.tag === 'wlg-report' ? this.sign(orderID) : null;
  }
  async valid(orderID, code) {
    if (!/^[A-Z0-9]{10,30}$/.test(orderID)) return false;
    return code === (await this.sign(orderID)) || (await this.unlock(orderID)) !== null;
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const earlier = /^\d+$/.test(env.EARLIER_DOLLARS || '') ? Number(env.EARLIER_DOLLARS) : null;
    if (!env.PAYPAL_CLIENT_SECRET || earlier === null) return json({ error: 'Not set up yet' }, 503);
    const counter = env.COUNTER.get(env.COUNTER.idFromName('main'));

    if (path === '/api/count' && request.method === 'GET') {
      return json({ count: earlier + (await counter.count()) }, 200, 'public, max-age=15');
    }

    if (path === '/api/record' && request.method === 'POST') {
      let orderID = '';
      try { orderID = String((await request.json()).orderID || ''); } catch { /* handled below */ }
      if (!/^[A-Z0-9]{10,30}$/.test(orderID)) return json({ error: 'Bad order ID' }, 400);
      try {
        let n = await counter.find(orderID);
        if (n === null) {
          if (!(await isRealDollar(orderID, env))) return json({ error: 'Not a completed dollar' }, 409);
          n = await counter.add(orderID);
        }
        return json({ number: earlier + n, count: earlier + (await counter.count()) });
      } catch (e) {
        console.error(e.message);
        return json({ error: 'Could not check with PayPal' }, 502);
      }
    }
    return json({ error: 'Not found' }, 404);
  },
};
