// Shared planning rules, used by the app and by the order worker (plain ES module, no DOM).
//
// Staples due rule (ported from build-staples.py v2):
//   every_week -> always added
//   when_due   -> added when last_bought + every_days <= delivery + 3 days,
//                 unless not bought for more than 2 x every_days + 7 days (probably dropped)
//   suggest    -> shown as a suggestion when due; added only if ticked

const DAY = 86400000;
const toDate = s => new Date(`${String(s).slice(0, 10)}T12:00:00Z`);
// Dates are UK dates: just after midnight in summer it's already tomorrow in
// London but still yesterday in UTC. (Dates at noon UTC, as below, are the same day either way.)
const UK = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
export const iso = d => UK.format(new Date(d));
export const addDays = (s, n) => iso(toDate(s).getTime() + n * DAY);
export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / DAY);

// Holiday mode: away = [{ from, to }] (dates, inclusive).
export const awayOn = (away = [], date) => away.find(a => a.from <= date && date <= a.to) || null;
// Away for most of a week (4+ of its 7 days).
export function awayWeek(away = [], wid) {
  let n = 0; for (let i = 0; i < 7; i++) if (awayOn(away, addDays(wid, i))) n++;
  return n >= 4;
}

// The calendar week a date is in, named after its Sunday. Plans used to be
// one per calendar week; older plan ids are these Sundays.
export function weekId(date = new Date()) {
  const d = toDate(iso(date));
  return iso(d.getTime() - d.getUTCDay() * DAY);
}

// ---------- Plans ----------
// A plan is one shop: the dinners, the delivery day and the changes made on
// the Basket screen. It stays open until it's ordered, then the next one
// starts, so there's no fixed week (Andrew orders whenever the food runs out).
// Plans are stored as weeks/{id}: the id is the date the plan was started
// (older plans: the Sunday of their week), with -2, -3... for a second plan
// started the same day.
const planKey = id => { const m = String(id).match(/^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/); return m ? [m[1], Number(m[2] || 1)] : [String(id), 0]; };
export function planCmp(a, b) {
  const [da, na] = planKey(a), [db, nb] = planKey(b);
  return da < db ? -1 : da > db ? 1 : na - nb;
}
// The plan being worked on: the newest one, unless it has been ordered (or
// put aside with "Start afresh": status 'closed'), in which case a
// new one (not saved until someone does something with it).
export function currentPlanId(weeks = {}, today = iso(new Date())) {
  const ids = Object.keys(weeks).sort(planCmp);
  const last = ids[ids.length - 1];
  if (last && !['ordered', 'closed'].includes(weeks[last].status)) return last;
  return newPlanId(ids, today);
}
export function newPlanId(ids = [], today = iso(new Date())) {
  const last = [...ids].sort(planCmp).pop();
  const base = last && planKey(last)[0] > today ? planKey(last)[0] : today;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!ids.includes(id) && (!last || planCmp(id, last) > 0)) return id;
  }
}
// The date a plan was started (for "Started Wed 11 Nov").
export const planDate = id => planKey(id)[0];

// Learning from the shop: a staple left out of an order is "skipped". Its next
// due date then counts from that order (skipped_on) instead of the last
// purchase, and 3 skips in a row turn it into a suggestion (see skipRule).
export const SKIPS_TO_SUGGEST = 3;
export function skipRule(s) {
  return (s.skips || 0) >= SKIPS_TO_SUGGEST && s.rule !== 'suggest' ? 'suggest' : s.rule;
}

export function stapleStatus(s, delivery) {
  if (s.dropped) return 'dropped';
  const rule = skipRule(s);
  if (s.skipped_on && daysBetween(s.skipped_on, delivery) < Math.min(7, s.every_days || 7)) return 'not_due';
  // Bought just now in an order placed outside the app (see ordersToCount):
  // not due yet, even an every-week thing.
  if (s.outside?.date && s.outside.date === s.last_bought && boughtRecently(s, s.last_bought, delivery)) return 'not_due';
  if (rule === 'every_week') return 'add';
  if (!s.last_bought || !s.every_days) return rule === 'suggest' ? 'suggest' : 'add';
  const since = daysBetween(s.last_bought, delivery);
  const from = s.skipped_on && s.skipped_on > s.last_bought ? s.skipped_on : s.last_bought;
  const due = daysBetween(from, delivery) + 3 >= s.every_days;
  if (!due) return 'not_due';
  if (since > 2 * s.every_days + 7 && !(s.skipped_on > s.last_bought)) return 'lapsed';
  return rule === 'suggest' ? 'suggest' : 'add';
}

// Dinners to cook, for the Recipes screen. Each dinner stays there until
// someone marks it cooked (or not making it), so the last shop's are still
// there after the next one has been ordered. Which plans count:
//   the current plan: its picks, ordered or not yet;
//   earlier plans: the dinners of an order that went ahead (any order that
//   wasn't cancelled; a failed one may have been finished in Sainsbury's app).
//   Earlier plans with no order at all are left out, since nothing was bought.
// weeks: { id: plan doc }, orders: order docs, current: the current plan's id.
// Returns [{ week, mealId, ordered, delivery, done }], oldest plan first.
export function toCook({ weeks = {}, orders = [], current }) {
  const out = [];
  for (const w of Object.values(weeks).sort((a, b) => planCmp(a.id, b.id))) {
    if (planCmp(w.id, current) > 0) continue;
    // A trial run (Settings › Order helper) buys nothing, so it doesn't count.
    const mine = orders.filter(o => o.week === w.id && o.state !== 'cancelled' && !o.trial);
    const placed = mine.find(o => o.state === 'placed');
    let ids;
    if (placed?.meals?.length) ids = placed.meals;
    else if (w.id === current || mine.length || w.status === 'ordered') ids = Object.keys(w.picks || {});
    else continue;
    for (const id of ids) {
      out.push({ week: w.id, mealId: id, ordered: !!placed || w.status === 'ordered', delivery: placed?.deliveryDate || w.orderedFor || w.deliveryDate || null, done: w.cooked?.[id] || null });
    }
  }
  return out;
}

// How many ideas come from each source (Settings › Meal ideas), saved as
// household.ideaMix. The total is always the sum of the three, so it can't
// disagree with them. sites: recipes new on the household's recipe sites;
// fresh: new dishes Claude invents; favourites: meals they've had before.
export const IDEA_MIX = { sites: 3, fresh: 3, favourites: 4 };
export const MIX_MAX = 10;       // per source
export const MIX_TOTAL_MAX = 15; // all together
export const MIX_KEYS = ['sites', 'fresh', 'favourites'];
export function ideaMix(h) {
  const saved = h?.ideaMix || {};
  const mix = {};
  for (const k of MIX_KEYS) {
    const n = Number(saved[k]);
    mix[k] = Number.isFinite(n) && saved[k] != null ? Math.max(0, Math.min(MIX_MAX, Math.round(n))) : IDEA_MIX[k];
  }
  // Too many in total: trim favourites, then new ideas, then sites.
  for (const k of ['favourites', 'fresh', 'sites']) {
    const over = mix.sites + mix.fresh + mix.favourites - MIX_TOTAL_MAX;
    if (over > 0) mix[k] -= Math.min(mix[k], over);
  }
  if (mix.sites + mix.fresh + mix.favourites === 0) mix.favourites = 1;
  return { ...mix, total: mix.sites + mix.fresh + mix.favourites };
}
// The mix for this time: site slots the sites can't fill (no sites, or not
// enough new recipes on them) become new ideas from Claude instead.
export function mixFor(mix, siteRecipes = 0) {
  const sites = Math.min(mix.sites, siteRecipes);
  return { ...mix, sites, fresh: mix.fresh + mix.sites - sites };
}
// Spreads picks across sites in turn (one from each before a second from any),
// newest first within a site. recipes: [{ source, published }]. Returns the order to try them in.
export function roundRobin(recipes = []) {
  const bySite = new Map();
  for (const r of [...recipes].sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')))) {
    if (!bySite.has(r.source)) bySite.set(r.source, []);
    bySite.get(r.source).push(r);
  }
  const out = [];
  for (let i = 0; out.length < recipes.length; i++) for (const list of bySite.values()) if (list[i]) out.push(list[i]);
  return out;
}

// Ideas from the meal library: favourites (most chosen) first, then meals not had for longest,
// skipping anything chosen in the last 2 weeks.
export function pickIdeas(meals, { count = 10, favourites = 4, today = iso(new Date()) } = {}) {
  // Not ones they said they wouldn't make again (unless they changed their mind since),
  // and not old suggestions nobody picked: those aren't their meals.
  const live = meals.filter(m => !m.archived && !wouldNot(m) && !isIdea(m));
  const recent = m => m.lastChosen && daysBetween(m.lastChosen, today) < 14;
  const favs = live.filter(m => (m.timesChosen || 0) > 0 && !recent(m))
    .sort((a, b) => (b.timesChosen || 0) - (a.timesChosen || 0) || String(a.lastChosen).localeCompare(String(b.lastChosen)))
    .slice(0, favourites);
  const rest = live.filter(m => !favs.includes(m) && !recent(m))
    .sort((a, b) => String(a.lastOffered || '').localeCompare(String(b.lastOffered || '')) || Math.random() - 0.5);
  const out = [...favs, ...rest].slice(0, count);
  if (out.length < count) out.push(...live.filter(m => !out.includes(m)).slice(0, count - out.length));
  return out.map(m => m.id);
}

// "Would you make it again?" after cooking (Recipes). verdicts: [{ again, by, on, note }].
export const lastVerdict = m => (m.verdicts || []).slice(-1)[0] || null;
export const wouldNot = m => lastVerdict(m)?.again === false;

// "Did the kids eat it?" after cooking (Recipes). kids: [{ ate, by, on }], newest last.
// A refusal never stops a meal being suggested; it's shown as a note instead.
export const lastKidsRefusal = m => (m.kids || []).filter(k => k.ate === false).slice(-1)[0] || null;
// "Kids refused this on 19 Nov 2026" (and whether they've eaten it since), or ''.
export function kidsNote(m, { short = false } = {}) {
  const r = lastKidsRefusal(m || {});
  if (!r?.on) return '';
  const date = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
  const since = (m.kids || []).filter(k => k.ate === true && String(k.on) > String(r.on)).slice(-1)[0];
  if (short) return `Kids refused ${date(r.on)}${since ? ', ate it since' : ''}`;
  return `Kids refused this on ${date(r.on)}${since ? `, but ate it on ${date(since.on)}` : ''}`;
}

// Ideas Claude (or a recipe site) suggested stay out of the meal library until
// someone picks them. Older docs have no idea flag: an unpicked meal added by
// Claude or a site (addedBy with no uid) counts as an idea.
export function isIdea(m) {
  if (m.idea != null) return m.idea === true && !m.timesChosen;
  return !!m.addedBy && !m.addedBy.uid && !m.timesChosen;
}

// ---------- Scaling recipes ----------
// "Serves 4", "4-6", "Makes 12" → the first number, or null.
export function servesNumber(s) {
  const m = String(s ?? '').match(/\d+/);
  const n = m ? Number(m[0]) : null;
  return n && n <= 30 ? n : null;
}
// How much to scale a meal: the number it's cooked for over what the recipe serves.
export function scaleFor(m, householdServes = 4) {
  const recipe = servesNumber(m.recipe?.servings || m.servings);
  const cook = Number(m.cookFor) || Number(householdServes) || null;
  return recipe && cook ? cook / recipe : 1;
}
const FRACTIONS = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
function fmtAmount(n) {
  if (n >= 10) return String(Math.round(n));
  const whole = Math.floor(n), rest = n - whole;
  const near = [[0, ''], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '']].reduce((a, b) => Math.abs(b[0] - rest) < Math.abs(a[0] - rest) ? b : a);
  const w = whole + (near[0] === 1 ? 1 : 0);
  return `${w || !near[1] ? w : ''}${near[1]}` || '0';
}
// Scale the amount at the start of a recipe line: "2 x 400g tins" → "3 x 400g tins",
// "1½ tbsp oil", "200g flour", "2-3 garlic cloves". Only the leading amount
// changes, so pack sizes later in the line ("400g") stay as they are.
export function scaleLine(line, f) {
  if (!f || Math.abs(f - 1) < 0.01) return line;
  const num = '(\\d+\\/\\d+|\\d+(?:[.,]\\d+)?(?:\\s*[¼½¾⅓⅔⅛])?|[¼½¾⅓⅔⅛])';
  const m = String(line).match(new RegExp(`^(\\s*)${num}(?:\\s*[-–]\\s*${num})?`));
  if (!m) return line;
  const val = t => {
    t = t.replace(',', '.').trim();
    if (t.includes('/')) { const [a, b] = t.split('/').map(Number); return b ? a / b : NaN; }
    const fr = t.match(/[¼½¾⅓⅔⅛]/);
    return (parseFloat(t) || 0) + (fr ? FRACTIONS[fr[0]] : 0);
  };
  const a = val(m[2]), b = m[3] ? val(m[3]) : null;
  if (!a || isNaN(a)) return line;
  const rest = line.slice(m[0].length);
  // Weights and spoons can be fractions; counts ("3 eggs", "2 x tins") are whole, or a half.
  const measured = /^\s*(g|kg|ml|l|ltr|litres?|cl|tbsp|tsp|tablespoons?|teaspoons?|cups?|oz|lb|pints?)\b/i.test(rest);
  const round = n => measured ? (n >= 20 ? String(Math.round(n / 5) * 5) : fmtAmount(n)) : n < 0.5 ? '½' : String(Math.round(n));
  return `${m[1]}${round(a * f)}${b ? `–${round(b * f)}` : ''}${rest}`;
}
// Packs to buy for a scaled meal: rounded, never below 1. Small changes (under
// a quarter) are ignored, since a pack usually covers a little more or less.
export function scaleQty(qty = 1, f = 1) {
  if (!f || Math.abs(f - 1) < 0.25) return qty;
  return Math.max(1, Math.round(qty * f));
}

// The week's shop: staples due + ingredients of the chosen meals + shared list items.
// Lines with the same product (or the same search term) are merged.
// qtys: { lineKey: n } quantities changed on the Shop screen. serves: how many the
// household cooks for (meals are scaled from what their recipe serves).
export function buildShop({ staples = [], meals = [], list = [], delivery, extras = {}, qtys = {}, serves = null }) {
  const lines = [];
  const byKey = new Map();
  const put = (line) => {
    const key = line.uid ? `uid:${line.uid}` : `q:${(line.search || line.name).toLowerCase()}`;
    const have = byKey.get(key);
    if (have) {
      // Two meals needing the same thing add up; a staple that a meal also needs doesn't.
      have.qty = have.source === 'meal' && line.source === 'meal' ? have.qty + (line.qty || 1) : Math.max(have.qty, line.qty || 1);
      have.for = [...new Set([...(have.for || []), ...(line.for || [])])];
      return;
    }
    byKey.set(key, line);
    lines.push(line);
  };
  for (const s of staples) {
    const st = stapleStatus(s, delivery);
    const on = extras[`staple:${s.id}`];
    if (st === 'add' && on !== false || (st !== 'add' && on === true)) {
      put({ key: `staple:${s.id}`, source: 'staple', uid: s.product_uid, name: s.name, qty: s.quantity || 1, status: st, ...(s.keep ? { keep: true } : {}) });
    }
  }
  for (const m of meals) {
    const f = serves ? scaleFor(m, serves) : 1;
    for (const ing of m.ingredients || []) {
      const key = `meal:${m.id}:${ing.item}`;
      // Store-cupboard things (oil, salt, stock...) only when ticked.
      if (extras[key] === false || (ing.pantry && extras[key] !== true)) continue;
      put({ key, source: 'meal', uid: ing.uid || null, search: ing.search || ing.item, name: ing.item, ...(ing.product ? { product: ing.product, usual: true } : {}), qty: scaleQty(ing.qty || 1, f), for: [m.name] });
    }
  }
  for (const it of list) {
    if (it.done) continue;
    put({ key: `list:${it.id}`, source: 'list', uid: it.uid || null, search: it.text, name: it.text, ...(it.product ? { product: it.product } : {}), qty: it.qty || 1, listId: it.id });
  }
  for (const l of lines) if (qtys[l.key] > 0) l.qty = qtys[l.key];
  return lines;
}

// After an order: what to record on a staple that was bought on `delivery`.
// Keeps a log of the last 30 purchases and re-learns how often it's bought:
// the gap since the last purchase moves the estimate 30% of the way, so one
// odd week doesn't swing it, but a real change shows within a few orders.
export function learnStaple(s, delivery, qty = 1) {
  const history = [...(s.history || []), { date: delivery, qty }].slice(-30);
  const update = { last_bought: delivery, times_bought: (s.times_bought || 0) + 1, history, skips: 0 };
  if (s.last_bought && s.last_bought < delivery && s.rule !== 'every_week') {
    const gap = daysBetween(s.last_bought, delivery);
    if (gap >= 3 && gap <= 180) {
      const was = s.every_days || gap;
      const now = Math.max(5, Math.round(0.7 * was + 0.3 * gap));
      update.every_days = now;
      if (Math.abs(now - was) >= 2) update.freqNote = `Now about every ${now} days (was ${was}), from your recent orders`;
    }
  }
  return update;
}

// "Your usual": match a typed list item ("shampoo", "shower gel x2") to the
// products the household has bought before. products is [{ u: uid, n: name,
// c: times bought, l: last bought 'YYYY-MM-DD' }]. Every typed word must be in
// the product name (plurals and a few common other names allowed). The usual
// is the most recently bought of those bought at least twice, so a brand you
// switched to beats one you bought a lot years ago; failing that, the most
// recent. Returns the matches in that order (best first), at most `max`.
const SAME = [['shower gel', 'body wash'], ['hand soap', 'hand wash'], ['loo roll', 'toilet tissue', 'toilet roll'], ['washing up liquid', 'washing up', 'dish soap'], ['nappies', 'nappy'], ['loo cleaner', 'toilet cleaner'], ['softener', 'fabric conditioner'], ['clingfilm', 'cling film'], ['tinfoil', 'foil'], ['bin bag', 'bin liner', 'refuse sack']];
const words = s => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
const stem = w => w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 3 && /(ches|shes|sses|xes|oes)$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
function variants(text) {
  const t = ' ' + words(text).join(' ') + ' ';
  const out = [t];
  for (const g of SAME) for (const a of g) if (t.includes(` ${a} `)) for (const b of g) if (b !== a) out.push(t.replace(` ${a} `, ` ${b} `));
  return out.map(v => v.trim().split(' ').map(stem));
}
export function matchUsual(text, products = [], max = 6) {
  if (!text || !products.length) return [];
  const qs = variants(text);
  const hits = products.filter(p => {
    const have = new Set(words(p.n || '').map(stem));
    return qs.some(q => q.length && q.every(w => have.has(w)));
  });
  const rank = p => [(p.c || 0) >= 2 ? 1 : 0, p.l || ''];
  hits.sort((a, b) => { const [ra, la] = rank(a), [rb, lb] = rank(b); return rb - ra || lb.localeCompare(la) || (b.c || 0) - (a.c || 0); });
  return hits.slice(0, max);
}

// Add a bought line to the products list (for "your usual" next time).
export function recordBought(products = [], uid, name, date) {
  const out = products.slice();
  const i = out.findIndex(p => String(p.u) === String(uid));
  if (i >= 0) out[i] = { ...out[i], n: name || out[i].n, c: (out[i].c || 0) + 1, l: date > (out[i].l || '') ? date : out[i].l };
  else out.push({ u: String(uid), n: name || '', c: 1, l: date });
  return out;
}

// Past products that might be a recipe ingredient, for Claude to choose from:
// ones matching all its words, then ones matching its last word ("Baby
// potatoes" also offers the other potatoes they buy).
// Pack sizes in the recipe's wording ("Sweet potatoes 1kg") are dropped first,
// or nothing would match. Products of a different kind ("Baby potatoes" for
// "Sweet potatoes") are never offered.
export function usualCandidates(item, products = [], max = 15) {
  const clean = itemName(item);
  const w = words(clean);
  const out = [...matchUsual(clean, products, max)];
  if (w.length > 1) for (const p of matchUsual(w[w.length - 1], products, max)) if (!out.includes(p)) out.push(p);
  return out.filter(p => sameKind(clean, p.n)).slice(0, max);
}

// A recipe ingredient's name without pack sizes, counts or "tin"/"pack"
// words: "Sweet potatoes 1kg" → "Sweet potatoes", "Sweetcorn tin" → "Sweetcorn".
const FILLER = new Set(['tin', 'tins', 'tinned', 'can', 'cans', 'canned', 'jar', 'jars', 'pack', 'packs', 'packet', 'bag', 'bags', 'bottle', 'bottles', 'carton', 'fresh', 'large', 'small', 'medium', 'of', 'a', 'some', 'sainsburys', 'sainsbury']);
export function itemName(item = '') {
  return words(searchTerms(item)).filter(w => !FILLER.has(w) && !/^\d/.test(w)).join(' ');
}

// Things whose name contains another thing's name but which aren't that thing.
// A product with one of these must have been asked for with it, and the other
// way round: sweet potatoes are not potatoes, coconut milk is not milk.
const KINDS = ['sweet potato', 'spring onion', 'coconut milk', 'almond milk', 'oat milk', 'soya milk', 'coconut cream', 'cream cheese', 'sweet chilli', 'tomato puree', 'tomato ketchup', 'potato chip', 'potato crisp', 'potato ring', 'chicken stock', 'beef stock', 'vegetable stock', 'garlic bread', 'onion ring', 'fish finger', 'fish cake', 'egg noodle', 'rice noodle', 'baking powder', 'icing sugar'];
const hasKind = (text, k) => (' ' + words(text).map(stem).join(' ') + ' ').includes(' ' + k.split(' ').map(stem).join(' ') + ' ');
export function sameKind(item, productName = '') {
  return KINDS.every(k => hasKind(item, k) === hasKind(productName, k) || !k.split(' ').some(w => hasKind(item, w)));
}

// Is this shop product the recipe ingredient itself? Every word of the
// ingredient (sizes and "tin" words dropped) must be in the product's name,
// and it mustn't be a different kind of thing (sweet potatoes for potatoes).
// "Sweet potatoes 1kg" fits "Sainsbury's Sweet Potato 1.25kg", not
// "Sainsbury's 1kg Baby Potatoes".
export function fitsItem(item, productName = '') {
  const want = words(itemName(item)).map(stem);
  if (!want.length) return true;
  const have = new Set(words(productName).map(stem));
  return want.every(w => have.has(w)) && sameKind(itemName(item), productName);
}

// ---------- Cheaper swaps ----------
// Sainsbury's search results already show offer prices in retail_price and
// unit_price, Nectar prices included ("Save 25% with Nectar", "Half price with
// Nectar"); original_unit_price is the price before the offer. Multibuys
// ("Buy 2 for £4.00 with Nectar", "3 for 2") aren't in those prices, so they're
// worked out here, and only count when the line buys enough to get them.

// "Buy any 2 for £5.00 with Nectar" → { n: 2, total: 5 }; "3 for 2" → { n: 3, pay: 2 }.
export function parseMultibuy(strap = '') {
  let m = String(strap).match(/(?:buy\s+)?(?:any\s+)?(\d+)\s+for\s+£\s?(\d+(?:\.\d+)?)/i);
  if (m && Number(m[1]) >= 2) return { n: Number(m[1]), total: Number(m[2]) };
  m = String(strap).match(/(?:buy\s+)?(?:any\s+)?(\d+)\s+for\s+(?:the\s+price\s+of\s+)?(\d+)\b(?!\.)/i);
  if (m && Number(m[1]) > Number(m[2]) && Number(m[2]) >= 1) return { n: Number(m[1]), pay: Number(m[2]) };
  return null;
}

// Price of one item when buying `qty`, after any multibuy it qualifies for.
export function eachPrice(p, qty = 1) {
  const price = Number(p.price);
  const mb = parseMultibuy(p.offer);
  if (!mb || qty < mb.n) return price;
  const deals = Math.floor(qty / mb.n), rest = qty % mb.n;
  const dealTotal = mb.total != null ? mb.total : price * mb.pay;
  return Math.min(price, (deals * dealTotal + rest * price) / qty);
}

// How much is in the pack, in the unit price's measure (kg, ltr, ea...):
// price ÷ unit price (both are after any offer, so the ratio holds).
export function packSize(p) {
  return p.unit && p.price ? Number(p.price) / Number(p.unit) * (Number(p.per) || 1) : null;
}

// Price per kg (or litre, or each) when buying `qty`, multibuys included.
export function unitCost(p, qty = 1) {
  const size = packSize(p);
  return size ? eachPrice(p, qty) / size : null;
}

// Is it on offer at this quantity? Either a price cut (Nectar prices
// included: the unit price is below what it was) or a multibuy the line gets.
export function onOffer(p, qty = 1) {
  if (p.was && p.unit && Number(p.was) > Number(p.unit) + 0.001) return true;
  return eachPrice(p, qty) < Number(p.price) - 0.001;
}

// Words to search for a product we already know by name: drops the store
// brand, range names, pack sizes and counts, so similar products come up too.
export function searchTerms(name = '') {
  return String(name)
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(sainsbury'?s|so organic|taste the difference|by sainsbury'?s|stamford street co\.?|be good to yourself)\b/gi, ' ')
    .replace(/\b\d+\s*[x×]\s*\d+(\.\d+)?\s*(kg|g|ml|l)?\b/gi, ' ')
    .replace(/\b\d+(\.\d+)?\s*(x\s*\d+(\.\d+)?\s*)?(kg|g|ml|l|ltr|cl|pint|pints|pk|pack|ea)\b/gi, ' ')
    .replace(/(^|\s)[x×]\s?\d+\b/gi, ' ')
    .replace(/[,|]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

// Choose the cheapest acceptable product for a line. `ref` is the product the
// line would otherwise get (the usual, or the search's top match); `others`
// are products judged to be the same thing. Only ones in the same measure and
// a similar pack size (75%–135% of ref) are compared, so the line's quantity
// still means the same amount of food. Only products on offer are swapped to
// (Andrew, 2026-11-07: not just because a basic version is cheaper). A swap needs to save at least 3% and
// 10p across the line. Returns { product, saving } or null to keep ref.
export function cheapestSwap(ref, others, qty = 1) {
  const refCost = unitCost(ref, qty), refSize = packSize(ref);
  if (!refCost || !refSize || ref.catchweight) return null;
  let best = null;
  for (const p of others) {
    if (!p || String(p.uid) === String(ref.uid) || p.available === false || p.catchweight || p.measure !== ref.measure || !onOffer(p, qty)) continue;
    const size = packSize(p), cost = unitCost(p, qty);
    if (!size || !cost || size < refSize * 0.75 || size > refSize * 1.35) continue;
    if (!best || cost < best.cost) best = { p, cost };
  }
  if (!best || best.cost > refCost * 0.97) return null;
  const saving = Math.round((refCost - best.cost) * refSize * qty * 100) / 100;
  return saving >= 0.1 ? { product: best.p, saving } : null;
}

// ---------- Aisles ----------
// The Basket screen groups lines the way the shop is laid out, so it's quick
// to untick what's already in the cupboard. Worked out from the line's name
// and the product name; anything unclear goes under "Everything else".
// Checked in this order, so "frozen peas" is Frozen, "flour tortillas" Bakery
// and "coconut milk" Food cupboard rather than Dairy.
export const AISLES = [
  ['frozen', 'Frozen', /\bfrozen\b|ice cream|ice lolly|fish fingers|oven chips|french fries|hash browns|\bpeas\b(?!.*\b(sugar|snap|mange|split|chick))/],
  ['household', 'Household & toiletries', /washing|laundry|detergent|fabric (conditioner|softener)|softener|bleach|cleaner|cleaning|wipes|kitchen (towel|roll)|toilet (roll|tissue)|loo roll|tissues|bin (bag|liner)|refuse|foil|cling ?film|baking paper|sandwich bags|freezer bags|sponge|dishwasher|washing up|shampoo|conditioner|shower|body wash|soap|hand wash|toothpaste|toothbrush|deodorant|nappies|nappy|razor|cotton|plasters|batteries|light bulb|lenor|fairy|persil|finish\b/],
  ['bakery', 'Bakery', /\bbread\b|loaf|bagels?|crumpets|muffins|croissants|pain au|brioche|\brolls?\b|baguette|ciabatta|focaccia|naan|pitta|pita|tortillas?\b(?! chips)|wraps?\b|flatbread|pancakes|scones|hot cross|teacakes/],
  ['cupboard', 'Food cupboard', /\btins?\b|\btinned\b|\bcans?\b|\bjar\b|chopped tomatoes|plum tomatoes|passata|tomato (puree|purée|paste|ketchup)|ketchup|mayonnaise|mayo\b|mustard|coconut milk|coconut cream|stock|gravy|\boil\b|vinegar|soy sauce|sauce\b|paste\b|pesto|spice|cumin|paprika|turmeric|garam|curry powder|chilli flakes|oregano|cinnamon|dried|\bsalt\b|pepper(corns)?\b(?!s)|\bflour\b|sugar\b|honey|jam\b|marmalade|peanut butter|chocolate spread|cereal|porridge|oats|granola|weetabix|cheerios|pasta\b|spaghetti|penne|rigatoni|fusilli|linguine|tagliatelle|lasagne sheets|orzo|noodles|\brice\b|couscous|quinoa|bulgur|lentils|chickpeas|kidney beans|black beans|baked beans|butter beans|cannellini|tuna\b|sardines|crisps|biscuits|crackers|nuts\b|almonds|cashews|raisins|sultanas|snack|popcorn|stock cubes|baking powder|bicarbonate|yeast|vanilla|cocoa|breadcrumbs|panko|tortilla chips|nachos|gruffalo/],
  ['drinks', 'Drinks', /juice|robinsons|orange squash|fruit squash|summer fruits squash|cordial|\bwater\b|sparkling|lemonade|cola|coffee|\btea\b|tea bags|beer|lager|cider|wine|prosecco|gin\b|whisky/],
  ['meat', 'Meat & fish', /chicken|turkey|duck|beef|steak|mince|lamb|pork|sausage|bacon|gammon|ham\b|pancetta|chorizo|salami|prosciutto|meatballs|burger|salmon|\bcod\b|haddock|hake|pollock|tuna steak|mackerel|trout|prawns?|king prawn|scampi|mussels|squid|fish\b|seafood|crab/],
  ['dairy', 'Dairy, eggs & chilled', /\bmilk\b|cheese|cheddar|mozzarella|parmesan|parmigiano|feta|halloumi|ricotta|mascarpone|paneer|brie|camembert|butter\b|spreadable|margarine|yoghurt|yogurt|fromage|cream\b|creme fraiche|crème fraîche|soured cream|sour cream|custard|\beggs?\b|hummus|houmous|tzatziki|guacamole|dip\b|fresh pasta|gnocchi|tofu|quorn|pastry|pizza\b|coleslaw|cottage|lurpak|kerrygold|actimel|petits filous|babybel|dairylea|cheestrings|frubes/],
  ['veg', 'Fruit & veg', /apples?|bananas?|oranges?|satsumas?|clementines?|easy peelers|lemons?|limes?|grapes|berries|strawberr|raspberr|blueberr|blackberr|melon|pineapple|mango|kiwi|pears?\b|plums?|peach|nectarine|cherries|avocado|tomato|potato|sweet potato|onions?|shallots?|garlic|ginger|chilli\b|chillies|peppers\b|pepper\b|carrots?|parsnips?|swede|celeriac|leeks?|celery|cucumber|lettuce|salad|spinach|rocket|watercress|kale|cavolo|cabbage|sprouts|broccoli|cauliflower|courgettes?|aubergines?|squash|pumpkin|mushrooms?|sweetcorn|corn on the cob|green beans|runner beans|mange ?tout|sugar ?snap|asparagus|beetroot|radish|spring onions?|herbs|coriander|parsley|basil|mint\b|thyme|rosemary|dill|chives|fruit|veg\b|vegetables/],
  ['other', 'Everything else', null],
];
export function aisleOf(line = {}) {
  const text = ` ${String(line.name || '')} ${String(line.product || '')} `.toLowerCase();
  return (AISLES.find(([, , re]) => re && re.test(text)) || AISLES[AISLES.length - 1])[0];
}

// ---------- Prices ----------
// Each basket the worker fills is remembered per product (meta/prices,
// { uid: { p: price each, d: date } }), so the Basket screen can show about
// what the shop will cost before anything is sent, and the review screen can
// say what has gone up since last time.
export function estimateShop(lines = [], prices = {}) {
  let total = 0, known = 0;
  for (const l of lines) {
    const p = l.uid != null ? prices[String(l.uid)]?.p : null;
    if (p > 0) { total += p * (l.qty || 1); known++; }
  }
  return { total: Math.round(total * 100) / 100, known, unknown: lines.length - known };
}
// How much more (or less) each one costs than last time, or 0 for a change
// under 5p (rounding on multi-buys and weighed items).
export function priceChange(was, now) {
  if (!(was > 0) || !(now > 0)) return 0;
  const d = Math.round((now - was) * 100) / 100;
  return Math.abs(d) >= 0.05 ? d : 0;
}

// ---------- orders booked in the Sainsbury's app ----------
// Sainsbury's order list (/order/v1/order): keep the ones still to come that
// can still be changed, as { orderNumber, start_time, end_time, date, total }.
// Fields seen on the real site: order_uid, status, total, slot_start_time,
// slot_end_time. A status that sounds finished, or an explicit "can't amend",
// rules an order out.
export function upcomingOrders(raw = [], now = new Date()) {
  return raw
    .filter(o => o?.order_uid && o.slot_start_time && new Date(o.slot_start_time) > now)
    .filter(o => !/cancel|deliver|complete|picked|refund|dispatch|transit/i.test(String(o.status || '')) && o.is_amendable !== false && o.can_amend !== false)
    .map(o => ({ orderNumber: String(o.order_uid), start_time: o.slot_start_time, end_time: o.slot_end_time || '', date: iso(o.slot_start_time), total: Number(o.total) || 0 }))
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
}
// The ones worth offering for a shop delivering on `day`: that day or either
// side. A plan marked "already booked" also looks a little further out, in case
// the day in the app is a little off.
export function ordersNear(list = [], day, booked = false) {
  return list.filter(o => Math.abs(daysBetween(day, o.date)) <= (booked ? 3 : 1));
}
// A slot reserved in the Sainsbury's app without checking out. It isn't an
// order, but the account holds it (about 2 hours) and the basket can be filled
// for it. GET /slot/v1/slot/reservation; reserving returns the same shape
// ({ slot: { start_time, end_time }, reserved_until }), and a released one says
// is_expired. Returns { start_time, end_time, reserved_until, date } while it
// still has `minLeft` minutes to run and the delivery is still to come, else null.
export function heldSlot(raw, now = new Date(), minLeft = 15) {
  const r = raw?.reservation || raw;
  if (!r || r.is_expired === true) return null;
  const slot = r.slot || r;
  const start = slot.start_time || r.slot_start_time;
  if (!start || new Date(start) <= now) return null;
  const until = r.reserved_until || r.reservation_expiry || r.expiry_time || '';
  if (until && new Date(until) - now < minLeft * 60000) return null;
  return { start_time: start, end_time: slot.end_time || r.slot_end_time || '', reserved_until: until, date: iso(start) };
}
// What a shop delivering on `day` could go into besides a new slot: orders
// already booked and a reserved slot, all near the day. Something is only
// used without asking when the plan is marked "already booked" and exactly one
// thing is on the picked day itself, and nothing else is near: with two or
// more (an order before Christmas and a slot for tonight), the household picks.
export function bookedChoice(existing = [], held = null, day, booked = false) {
  if (!booked) return null;
  const all = [...existing.map(o => ({ kind: 'order', date: o.date, id: o.orderNumber })), ...(held ? [{ kind: 'held', date: held.date, id: 'held' }] : [])];
  return all.length === 1 && all[0].date === day ? all[0] : null;
}

// ---------- orders placed outside the app ----------
// Shopping straight in the Sainsbury's app (or adding to an order there) means
// staples were bought that the app didn't see. Each order run reads the
// Sainsbury's order list (/order/v1/order) and counts the contents of any order
// not counted yet: delivered, or arriving before this shop's `day`, and not
// cancelled. `skip` is the order this shop is going into, if any. Returns
// [{ orderNumber, date, start_time, total, arrived }], oldest first; `arrived`
// orders can't change any more, so they're only counted once.
export function ordersToCount(raw = [], { counted = [], day, skip = '', now = new Date() } = {}) {
  const done = new Set(counted.map(String));
  return raw
    .filter(o => o?.order_uid && o.slot_start_time && !done.has(String(o.order_uid)) && String(o.order_uid) !== String(skip || ''))
    .filter(o => !/cancel|refund/i.test(String(o.status || '')))
    .map(o => ({ orderNumber: String(o.order_uid), date: iso(o.slot_start_time), start_time: o.slot_start_time, total: Number(o.total) || 0, arrived: new Date(o.slot_start_time) <= now }))
    .filter(o => !day || o.date < day)
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
}
// What's in one order (/order/v1/order/{number}): [{ uid, name, qty }]. Things
// sold by weight count as one each.
export function orderItems(detail) {
  return (detail?.order_items || detail?.order?.order_items || [])
    .filter(i => i?.product?.product_uid)
    .map(i => ({ uid: String(i.product.product_uid), name: i.product.name || '', qty: !i.uom || i.uom === 'ea' ? Math.max(1, Math.round(Number(i.quantity) || 1)) : 1 }));
}
// The staples an order bought, if it's newer than what the app already knows
// (an older order, or the app's own one, is already counted): [{ s, qty }].
export function stapleBuys(staples = [], items = [], date) {
  const qty = new Map();
  for (const i of items) qty.set(i.uid, (qty.get(i.uid) || 0) + (i.qty || 1));
  return staples
    .map(s => ({ s, qty: qty.get(String(s.id)) || qty.get(String(s.product_uid)) || 0 }))
    .filter(x => x.qty && (!x.s.last_bought || date > x.s.last_bought));
}
// A staple due in this shop that was bought outside the app on `date` is left
// out if the next one wouldn't be due yet by the usual rule (bought within
// every_days − 3 of the delivery). That goes for every-week things too:
// milk bought on Monday doesn't need buying again for Wednesday.
export function boughtRecently(s, date, delivery) {
  return !!date && daysBetween(date, delivery) >= 0 && daysBetween(date, delivery) + 3 < (s.every_days || 7);
}
