// Public Recipe Box: everyone reads the published recipes; only the owner can change them.
// The owner password is the OWNER_PASSWORD environment variable in Netlify.
import { getStore } from "@netlify/blobs";

const json = (body, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const store = () => getStore({ name: "recipe-box", consistency: "strong" });

function isOwner(req) {
  const want = Netlify.env.get("OWNER_PASSWORD") || "";
  const got = req.headers.get("x-owner-key") || "";
  if (!want || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

export default async (req) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const data = await store().get("public");
    if (!data) return json({ error: "not published yet" }, 404);
    // The owner also gets her private week plan and shopping checkmarks.
    if (req.headers.get("x-owner-key") && isOwner(req)) {
      const priv = await store().get("owner-plan");
      if (priv) return json(Object.assign(JSON.parse(data), JSON.parse(priv)));
    }
    return json(data);
  }

  if (!Netlify.env.get("OWNER_PASSWORD")) return json({ error: "owner password not set up" }, 503);
  if (!isOwner(req)) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: "wrong password" }, 401);
  }

  if (req.method === "POST" && url.searchParams.has("check")) return json({ ok: true });

  if (req.method === "PUT") {
    const text = await req.text();
    if (text.length > 4500000) return json({ error: "too big" }, 413);
    let d;
    try {
      d = JSON.parse(text);
      if (!d || !Array.isArray(d.R)) throw 0;
    } catch (e) {
      return json({ error: "bad data" }, 400);
    }
    await store().set("public", JSON.stringify({ R: d.R, rt: d.rt || {}, del: d.del || {}, at: Date.now() }));
    if (Array.isArray(d.plan)) {
      await store().set("owner-plan", JSON.stringify({ plan: d.plan, shop: d.shop || {}, ps: d.ps || {}, ss: d.ss || {} }));
    }
    return json({ ok: true });
  }

  return json({ error: "method" }, 405);
};

export const config = { path: "/api/recipes" };
