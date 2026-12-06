// One-off, read-only: last orders' lines/log, products and meals about potatoes and water.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore();
const out = {};
const re = /potato|volvic|evian|water/i;
const ts = v => v?.toDate?.()?.toISOString?.() ?? v;
for (const h of (await db.collection('households').get()).docs) {
  const o = out[h.id.slice(0, 4)] = {};
  o.products = ((await h.ref.collection('meta').doc('products').get()).data()?.items || []).filter(p => re.test(p.n || ''));
  o.meals = (await h.ref.collection('meals').get()).docs.map(m => ({ id: m.id, ...m.data() })).filter(m => (m.ingredients || []).some(g => re.test(JSON.stringify(g))) && (m.createdAt?.toDate?.() > new Date('2026-11-20') || /sweet/i.test(JSON.stringify(m.ingredients))))
    .map(m => ({ id: m.id, name: m.name, idea: m.idea, addedBy: m.addedBy?.name, ingredientsBy: m.ingredientsBy, created: ts(m.createdAt), ingredients: m.ingredients.filter(g => re.test(JSON.stringify(g))) }));
  const staples = (await h.ref.collection('staples').get()).docs.map(d => ({ id: d.id, ...d.data() })).filter(s => re.test(JSON.stringify([s.name, s.product, s.uid, s.search])));
  o.staples = staples.map(s => { const { history, ...rest } = s; return rest; });
  const orders = (await h.ref.collection('orders').orderBy('createdAt', 'desc').limit(4).get()).docs;
  o.orders = orders.map(d => { const x = d.data(); return { id: d.id, state: x.state, created: ts(x.createdAt), amend: x.amend, deliveryDate: x.deliveryDate, week: x.week, meals: x.meals,
    log: (x.log || []).map(l => typeof l === 'string' ? l : { ...l, at: ts(l.at) }),
    lines: (x.lines || []).filter(l => re.test(JSON.stringify(l))),
    basket: (x.basket?.items || []).filter(i => re.test(i.name || '')), keys: Object.keys(x) }; });
}
process.stdout.write(JSON.stringify(out, null, 1));
