import { browseRecipes } from '../worker/feeds.mjs';
import { fetchRecipe } from '../worker/recipe.mjs';
for (const url of ['https://www.bbcgoodfood.com/recipes', 'https://www.recipetineats.com/category/quick-and-easy/', 'https://www.bbcgoodfood.com/']) {
  const links = await browseRecipes(url);
  console.log(`\n== ${url}: ${links.length} candidate links`);
  let ok = 0, n = 0;
  for (const l of links.sort(() => Math.random() - 0.5).slice(0, 8)) {
    n++;
    try { const r = await fetchRecipe(l.url); ok++; console.log(`  OK   ${l.url} -> ${r.name} (${r.ingredients.length})`); } catch (e) { console.log(`  no   ${l.url} (${e.message})`); }
  }
  console.log(`  ${ok}/${n} were recipes`);
}
