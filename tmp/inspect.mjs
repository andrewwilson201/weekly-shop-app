// One-off, read-only: what the last idea run produced and what ideaMix is saved.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore();
const out = {};
for (const h of (await db.collection('households').get()).docs) {
  const d = h.data();
  const o = out[h.id.slice(0, 4)] = { ideaMix: d.ideaMix ?? null, recipeSources: d.recipeSources ?? null, recipeSourceStatus: d.recipeSourceStatus ?? null };
  const meals = new Map((await h.ref.collection('meals').get()).docs.map(m => [m.id, m.data()]));
  o.mealCount = meals.size; o.ideaFlagged = [...meals.values()].filter(m => m.idea).length;
  const weeks = (await h.ref.collection('weeks').orderBy('createdAt', 'desc').limit(3).get()).docs;
  o.weeks = weeks.map(w => { const x = w.data(); return {
    id: w.id, status: x.status, madeBy: x.madeBy, ideasBy: x.ideasBy, createdAt: x.createdAt?.toDate?.()?.toISOString(), from: x.from,
    offered: (x.offered || []).map(id => { const m = meals.get(id) || {}; return { id, name: m.name, timesChosen: m.timesChosen, idea: m.idea, addedBy: m.addedBy?.name, source: m.source, lastOffered: m.lastOffered, created: m.createdAt?.toDate?.()?.toISOString(), reason: x.reasons?.[id] }; }) }; });
}
process.stdout.write(JSON.stringify(out, null, 1));
