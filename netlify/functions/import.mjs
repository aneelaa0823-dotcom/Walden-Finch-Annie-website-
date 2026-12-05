// Recipe import: fetches a recipe web page and reads its structured recipe data
// (schema.org Recipe JSON-LD, which most recipe sites include). Owner only.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

function isOwner(req) {
  const want = Netlify.env.get("OWNER_PASSWORD") || "";
  const got = req.headers.get("x-owner-key") || "";
  if (!want || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

function safeUrl(s) {
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".")) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":")) return null; // no raw IP addresses
  return u;
}

async function get(url, max, accept) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        accept,
        "accept-language": "en-US,en;q=0.9",
      },
    });
    if (!r.ok) return { status: r.status };
    if (r.url && !safeUrl(r.url)) return { status: 400 };
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > max) return { status: 413 };
    return { status: 200, buf, type: (r.headers.get("content-type") || "").split(";")[0].trim() };
  } catch (e) {
    return { status: 504 };
  } finally {
    clearTimeout(t);
  }
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", frac12: "½", frac14: "¼", frac34: "¾", deg: "°", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…" };
function clean(s) {
  return String(s == null ? "" : s)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z0-9]+);/gi, (m, n) => (ENT[n.toLowerCase()] != null ? ENT[n.toLowerCase()] : m))
    .replace(/\s+/g, " ")
    .trim();
}

function isRecipe(o) {
  const t = o && o["@type"];
  return t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"));
}
function findRecipe(o, depth = 0) {
  if (!o || typeof o !== "object" || depth > 6) return null;
  if (isRecipe(o)) return o;
  const kids = Array.isArray(o) ? o : [o["@graph"], o.mainEntity, o.mainEntityOfPage].filter(Boolean);
  for (const k of kids) {
    const f = findRecipe(k, depth + 1);
    if (f) return f;
  }
  return null;
}

function steps(x, out = []) {
  if (!x) return out;
  if (typeof x === "string") {
    clean(x.replace(/<\/(p|li)>|<br\s*\/?>/gi, "\n")).split(/\n+/).forEach((s) => s.trim() && out.push(s.trim()));
    return out;
  }
  if (Array.isArray(x)) { x.forEach((y) => steps(y, out)); return out; }
  if (x.itemListElement) { steps(x.itemListElement, out); return out; }
  const t = clean(x.text || x.name || "");
  if (t) out.push(t);
  return out;
}

function num(v) {
  const m = String(v == null ? "" : v).match(/\d+(\.\d+)?/);
  return m ? m[0] : "";
}

function pickImage(im) {
  if (!im) return "";
  if (typeof im === "string") return im;
  if (Array.isArray(im)) return pickImage(im[im.length > 1 ? 1 : 0]) || pickImage(im[0]);
  return im.url || im.contentUrl || "";
}

export default async (req) => {
  if (!Netlify.env.get("OWNER_PASSWORD")) return json({ error: "Owner login isn't set up on the site." }, 503);
  if (!isOwner(req)) return json({ error: "Please log in as owner first." }, 401);

  const u = safeUrl(new URL(req.url).searchParams.get("url") || "");
  if (!u) return json({ error: "That doesn't look like a website link." }, 400);

  const page = await get(u.href, 6000000, "text/html,application/xhtml+xml");
  if (page.status !== 200) {
    const msg = page.status === 403 || page.status === 401
      ? "That site blocked the request. Try pasting the recipe in instead."
      : "Couldn't open that page. Check the link and try again.";
    return json({ error: msg }, 422);
  }
  const html = new TextDecoder().decode(page.buf);

  let r = null;
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while (!r && (m = re.exec(html))) {
    const txt = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, "");
    try { r = findRecipe(JSON.parse(txt)); } catch (e) { /* skip bad blocks */ }
  }
  if (!r) return json({ error: "Couldn't find a recipe on that page. Try pasting it in instead." }, 422);

  const yieldv = Array.isArray(r.recipeYield) ? r.recipeYield.map(String).find((y) => /\d/.test(y)) : r.recipeYield;
  const n = r.nutrition || {};
  const out = {
    title: clean(r.name),
    servings: +num(yieldv) || 4,
    ing: (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : r.ingredients || []).map(clean).filter(Boolean),
    steps: steps(r.recipeInstructions).map(clean).filter(Boolean),
    nut: { cal: num(n.calories), pro: num(n.proteinContent), carb: num(n.carbohydrateContent), fat: num(n.fatContent) },
    source: u.href,
    img: "",
  };

  let imUrl = pickImage(r.image);
  if (imUrl) {
    try { imUrl = new URL(imUrl, u.href).href; } catch (e) { imUrl = ""; }
  }
  if (imUrl && safeUrl(imUrl)) {
    const im = await get(imUrl, 5000000, "image/avif,image/webp,image/jpeg,image/png,image/*");
    if (im.status === 200 && /^image\//.test(im.type)) {
      out.img = "data:" + im.type + ";base64," + Buffer.from(im.buf).toString("base64");
    }
  }
  return json(out);
};

export const config = { path: "/api/import" };
