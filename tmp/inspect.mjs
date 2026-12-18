// One-off, read-only: the last orders' state and log.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore();
const out = {};
const ts = v => v?.toDate?.()?.toISOString?.() ?? v;
for (const h of (await db.collection('households').get()).docs) {
  const orders = (await h.ref.collection('orders').orderBy('createdAt', 'desc').limit(4).get()).docs;
  out[h.id.slice(0, 4)] = orders.map(d => { const x = d.data(); return { id: d.id, state: x.state, created: ts(x.createdAt), amend: x.amend, addTo: x.addTo, booked: x.booked, deliveryDate: x.deliveryDate, message: x.message, slot: x.slot, log: x.log, nLines: (x.lines || []).length, keys: Object.keys(x) }; });
}
process.stdout.write(JSON.stringify(out, null, 1));
