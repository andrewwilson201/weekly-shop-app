// One-off, read-only: which recipe-site items were available and whether their pages read.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { recentRecipes, recipeSources } from '../worker/feeds.mjs';
import { fetchRecipe } from '../worker/recipe.mjs';
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore();
const out = {};
for (const h of (await db.collection('households').get()).docs) {
  if (!h.id.startsWith('qpcs')) continue;
  const meals = (await h.ref.collection('meals').get()).docs.map(d => d.data());
  const seen = new Set(meals.filter(m => m.source).map(m => m.source));
  const { recipes, status } = await recentRecipes(recipeSources(h.data()));
  out.status = status;
  out.items = [];
  for (const r of recipes) {
    const x = { source: r.source, title: r.title, url: r.url, published: r.published, alreadyInMeals: seen.has(r.url) };
    try { const p = await fetchRecipe(r.url); x.read = `ok: ${p.name} (${p.ingredients.length} ingredients)`; } catch (e) { x.read = `failed: ${e.message}`; }
    out.items.push(x);
  }
}
process.stdout.write(JSON.stringify(out, null, 1));
