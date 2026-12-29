# 💵 SendMeOneDollar.org

A shameless, single-page website with exactly one request: **send me one dollar.**

No pitch. No product. Just a dollar. Please.

🔗 **Live site:** [sendmeonedollar.org](https://sendmeonedollar.org)

---

## What this is

A single `index.html` (HTML, CSS, vanilla JavaScript, no build step) with a PayPal checkout button, plus a tiny counter that says which dollar you were.

- **Site:** GitHub Pages, with Cloudflare in front. A push to `main` publishes it.
- **Counter:** a Cloudflare Worker in `counter/`, answering `sendmeonedollar.org/api/*`. It checks each order with PayPal before counting it. If it isn't running, the site works and shows no counter.

## Counter setup

1. In Cloudflare, create a Worker from this repository with the root directory set to `counter`.
2. Add two secrets to the Worker:
   - `PAYPAL_CLIENT_SECRET`: from the live app in the PayPal developer dashboard
   - `EARLIER_DOLLARS`: how many real payments arrived before the counter existed (`0` if none)

## Licence

Do whatever you want with the code. The dollar, however, is mine. 💵
