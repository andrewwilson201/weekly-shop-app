// End-to-end check against the Firebase emulators and the pretend shop:
//   firebase emulators:start --only auth,firestore   (in one terminal)
//   python3 -m http.server 8000                       (in another)
//   node test/e2e.mjs
// Two people sign in, share a household, pick meals, add to the list, and
// order; the worker (SAINSBURYS_FAKE=1) drives the order to "placed".
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';

const BASE = 'http://localhost:8000/?emulator';
const SHOTS = process.env.SHOTS || 'test/shots';
mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(`FAILED: ${m}`); console.log(`ok - ${m}`); };

async function signIn(page, name, email) {
  // Google's popup can't load in the test sandbox, so use the emulator-only email sign-in.
  await page.fill('form[data-form=testSignIn] input[name=name]', name);
  await page.fill('form[data-form=testSignIn] input[name=email]', email);
  await page.click('text=Test sign in');
  await page.waitForSelector('h1:not(:has-text("Weekly Shop"))', { timeout: 15000 });
}

// New households can only be made while config/open exists (firestore.rules).
// The emulator lets the "owner" token write past the rules.
{
  const res = await fetch('http://localhost:8081/v1/projects/weekly-shop-177b1/databases/(default)/documents/config?documentId=open', { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { by: { stringValue: 'e2e' } } }) });
  if (!res.ok && res.status !== 409) throw new Error(`Couldn't open the emulator for new households: ${res.status}`);
}
const browser = await chromium.launch();
// DARK=1 and WIDE=1 re-run the same flow in dark mode or at desktop width, for screenshots.
const phone = { viewport: process.env.WIDE ? { width: 1280, height: 900 } : { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: process.env.DARK ? 'dark' : 'light' };
const a = await (await browser.newContext(phone)).newPage();
const b = await (await browser.newContext(phone)).newPage();
for (const p of [a, b]) { p.on('pageerror', e => console.log('PAGE ERROR', e.message)); p.on('console', m => m.type() === 'error' && console.log('CONSOLE', m.text())); }
a.on('dialog', d => d.accept()); b.on('dialog', d => d.accept());

// Andrew makes the household
await a.goto(BASE);
await a.screenshot({ path: `${SHOTS}/01-signin.png` });
await signIn(a, 'Andrew Wilson', 'andrew@example.com');
assert(await a.isVisible('text=Set up your household'), 'new user sees household setup');
await a.click('text=Create household');
await a.waitForSelector('text=Load starter meals');
await a.click('text=Load starter meals');
await a.waitForSelector('text=Pick from our meals now');
await a.click('text=Pick from our meals now');
await a.waitForSelector('.meal');
assert((await a.$$('.meal')).length === 10, '10 meal ideas offered');

// Invite link → Tessa joins
await a.goto(`${BASE}#/settings`);
const link = await a.inputValue('input[readonly]');
assert(/join=/.test(link), 'invite link shown');
const code = new URL(link).searchParams.get('join');
await b.goto(`${BASE}&join=${code}`);
await signIn(b, 'Tessa Lamb', 'tessa@example.com');
await b.waitForSelector('text=Join “');
await b.screenshot({ path: `${SHOTS}/02-join.png` });
await b.click('button:has-text("Join")');
await b.waitForSelector('.meal');
assert(true, 'Tessa joined and sees the same ideas');

// Picks from both, live
await a.goto(`${BASE}#/week`); await a.waitForSelector('.meal');
await a.locator('.meal').nth(0).click(); await sleep(500);
await a.locator('.meal').nth(1).click(); await sleep(500);
await b.locator('.meal').nth(2).click(); await sleep(800);
await a.waitForSelector('.meal.on >> nth=2');
assert((await a.$$('.meal.on')).length === 3, 'picks from both people show up live');
await a.click('.days button >> nth=2');
await sleep(600);
await a.screenshot({ path: `${SHOTS}/03-week.png`, fullPage: true });
assert(await a.locator('.tabs a').count() === 4 && await a.isVisible('.flow a.now:has-text("Dinners")'), 'four tabs, and the week shows its steps');

// Shared list
await b.goto(`${BASE}#/list`);
await b.fill('input[name=text]', 'Olive oil'); await b.press('input[name=text]', 'Enter');
await b.fill('input[name=text]', 'Something that has nothing'); await b.press('input[name=text]', 'Enter');
await a.goto(`${BASE}#/list`);
await a.waitForSelector('text=Olive oil');
assert(true, 'list item from Tessa appears for Andrew');
await a.screenshot({ path: `${SHOTS}/04-list.png` });

// Staples import
await a.goto(`${BASE}#/settings`);
// SEED=path uses another seed file, e.g. one made from real orders by tools/make-seed.py.
const seed = process.env.SEED || 'test/fixtures/staples.json';
if (seed) {
  await a.setInputFiles('input[type=file]', seed);
  await a.waitForSelector('text=Imported');
  await a.goto(`${BASE}#/staples`);
  await a.waitForSelector('.list li');
  assert((await a.$$('.list li')).length > 10, 'staples imported');
  await a.screenshot({ path: `${SHOTS}/05-staples.png`, fullPage: true });
}

// "Your usual": typed list items match products bought before
await a.goto(`${BASE}#/settings`);
await a.setInputFiles('input[type=file]', 'test/fixtures/products.json');
await a.waitForSelector('text=Imported');
await a.goto(`${BASE}#/list`);
await a.fill('input[name=text]', 'shampoo'); await a.press('input[name=text]', 'Enter');
await a.fill('input[name=text]', 'shower gel'); await a.press('input[name=text]', 'Enter');
await a.waitForSelector('text=Your usual: Head & Shoulders');
await a.waitForSelector('text=Your usual: Old Brand Rose Body Wash', { timeout: 5000 });
assert(true, 'shower gel matches a body wash bought before');
assert(await a.isVisible("li:has-text('Olive oil') >> text=Sainsbury's top match"), 'item never bought before is left to the search');
await a.click("li:has-text('shampoo') >> button:has-text('Change')");
await a.waitForSelector('.chooser');
await a.screenshot({ path: `${SHOTS}/04b-usual.png`, fullPage: true });
await a.click('.chooser button:has-text("Aussie")');
await a.waitForSelector('text=Ordering: Aussie Miracle Moist');
assert(true, 'a different past product can be picked');

// Meals are grouped into categories, collapsed until tapped; search opens the matching ones
await b.goto(`${BASE}#/meals`);
await b.waitForSelector('details.cat');
assert(await b.$$eval('details.cat[open]', d => d.length) === 0, 'meal categories start collapsed');
assert(!(await b.isVisible('text=Garlic king prawn linguine')), 'meals are hidden inside their category');
await b.screenshot({ path: `${SHOTS}/05a-meal-groups.png`, fullPage: true });
await b.click('details.cat[data-cat=pasta] > summary');
await b.waitForSelector('text=Garlic king prawn linguine');
assert(true, 'tapping a category shows its meals');
await b.screenshot({ path: `${SHOTS}/05a2-meal-group-open.png`, fullPage: true });
await b.fill('input[data-filter=mealList]', 'pie');
await b.waitForSelector('text=Chicken, leek and mushroom pie');
assert(await b.isHidden('details.cat[data-cat=pasta]'), 'search hides categories with no match and opens the rest');
await b.screenshot({ path: `${SHOTS}/05a3-meal-search.png`, fullPage: true });
await b.fill('input[data-filter=mealList]', '');
await b.waitForSelector('details.cat[data-cat=curry]:not([open])', { state: 'attached' });
assert(await b.$eval('details.cat[data-cat=pasta]', d => d.open), 'clearing the search puts categories back as they were');
await b.click('details.cat[data-cat=fakeaway] > summary');
await b.click('text=Homemade pizza night');
await b.selectOption('select[name=category]', 'veg');
await b.click('button:has-text("Save")');
await b.waitForSelector('details.cat[data-cat=veg]');
await b.click('details.cat[data-cat=veg] > summary');
await b.waitForSelector('details.cat[data-cat=veg] >> text=Homemade pizza night');
assert(true, 'a meal can be moved to another category');

// Recipe from a link (the worker reads test/fixtures/recipe.html instead of the web)
await b.goto(`${BASE}#/meals`);
await b.fill('input[name=url]', 'https://example.com/recipes/easy-chicken-fajitas');
await b.click('button:has-text("Add recipe")');
await b.waitForSelector('text=Reading the recipe');
const env = { ...process.env, FIRESTORE_EMULATOR_HOST: 'localhost:8081', RECIPE_FAKE: '1', CLAUDE_FAKE: '1' };
await new Promise(r => spawn(process.execPath, ['worker/run.mjs', 'check'], { env, stdio: 'inherit' }).on('exit', r));
await b.waitForSelector('text=11 ingredients added', { timeout: 15000 });
await b.screenshot({ path: `${SHOTS}/05b-import.png`, fullPage: true });
await a.goto(`${BASE}#/week`);
await a.waitForSelector('.meal.on:has-text("Easy chicken fajitas")');
assert(true, 'recipe link became a meal, picked for this week');
await b.click('text=Check it');
await b.waitForSelector('.ing-row');
assert(await b.$$eval('.ing-row', rows => rows.some(r => /olive oil/i.test(r.querySelector('input[type=text]').value) && r.querySelector('[data-change=ingPantry]').checked)), 'cupboard items marked');
// The editor: one row per ingredient, with − / + and Add ingredient
{
  const n = await b.locator('.ing-row').count();
  await b.click('button:has-text("Add ingredient")');
  await b.locator('.ing-row input[data-keep$=":item"]').last().fill('Limes');
  await b.locator('.ing-row').last().locator('button[aria-label="One more"]').click();
  await b.waitForSelector('.ing-row:last-child .stepper b:has-text("2")');
  assert(await b.locator('.ing-row input[data-keep$=":item"]').last().inputValue() === 'Limes', 'typed text survives − / + in the meal editor');
  await b.locator('.ing-row').last().locator('button[aria-label^="Remove"]').click();
  await b.waitForFunction(k => document.querySelectorAll('.ing-row').length === k, n);
  await b.screenshot({ path: `${SHOTS}/05c-meal-editor.png`, fullPage: true });
  await b.click('button:has-text("Save")');
  await b.waitForSelector('#mealList');
  assert(true, 'meal saved from the row editor');
}

// Claude ideas (CLAUDE_FAKE gives a canned answer, no API call); picks are kept
await a.goto(`${BASE}#/week`); await a.waitForSelector('.meal');
const picksBefore = (await a.$$('.meal.on')).length;
await a.click('button:has-text("Ask Claude for fresh ideas")');
await a.waitForSelector('text=Claude is thinking');
await new Promise(r => spawn(process.execPath, ['worker/run.mjs', 'check'], { env: { ...env, CLAUDE_FAKE: '1', FEEDS_FAKE: '1' }, stdio: 'inherit' }).on('exit', r));
await a.waitForSelector('text=Pretend new dish', { timeout: 15000 });
assert(await a.isVisible('text=From The Guardian'), "one idea from the Guardian's recipes this week");
assert(await a.isVisible('text=Pretend theguardian.com recipe'), 'the recipe site idea is shown');
{
  const card = a.locator('.meal', { hasText: 'Pretend theguardian.com recipe' });
  assert(!(await card.evaluate(el => el.classList.contains('on'))), 'the recipe site idea is not picked');
  await card.locator('[data-act=viewRecipe]').click();
  await a.waitForSelector('.method');
  assert(await a.isVisible('a.chip:has-text("theguardian.com")'), 'Recipe shows the method in the app, with a link to the page');
  await a.goBack(); await a.waitForSelector('.meal');
  assert(!(await a.locator('.meal', { hasText: 'Pretend theguardian.com recipe' }).evaluate(el => el.classList.contains('on'))), 'opening the recipe does not pick the meal');
}
assert(await a.isVisible('text=New from Claude'), 'new dish from Claude added to the ideas');
assert(await a.isVisible('text=Because you liked'), 'Claude reasons shown');
assert((await a.$$('.meal.on')).length === picksBefore, 'picks kept when Claude refreshes ideas');
await a.screenshot({ path: `${SHOTS}/05d-claude-ideas.png`, fullPage: true });

// Type a dinner on Next shop: meals you already have are offered as you type;
// a new one is picked straight away and Claude (pretend) works out what to buy.
await a.goto(`${BASE}#/week`); await a.waitForSelector('form[data-form=addDish]');
{
  const box = 'form[data-form=addDish] input[name=dish]';
  assert(!(await a.isVisible('#dishMatches')), 'no meal suggestions before typing');
  await a.fill(box, 'turkey spag');
  await a.waitForSelector('#dishMatches li:has-text("Turkey meatballs with spaghetti"):visible');
  assert(await a.locator('#dishMatches li:visible').count() === 1, 'typing finds the meal you already have, word by word');
  await a.evaluate(() => { const f = document.querySelector('form[data-form=addDish]'); document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, f.getBoundingClientRect().top + window.scrollY - 200); });
  await a.evaluate(() => { document.getElementById('toast').style.display = 'none'; });
  await a.screenshot({ path: `${SHOTS}/05t1-type-dish-match.png` });
  await a.evaluate(() => { document.getElementById('toast').style.display = ''; });
  await a.fill(box, 'homemade PIZZA night');
  await a.press(box, 'Enter');
  await a.waitForSelector('.meal.on:has-text("Homemade pizza night")');
  assert(await a.locator('.meal:has-text("Homemade pizza night")').count() === 1, 'typing a meal you already have picks that one, not a copy');
  await a.fill(box, 'spaghetti Bolognese');
  await a.press(box, 'Enter');
  await a.waitForSelector('.meal.on:has-text("Spaghetti Bolognese") >> text=Working out ingredients');
  assert(await a.inputValue(box) === '', 'the box empties after adding');
  await a.evaluate(() => { const f = document.querySelector('form[data-form=addDish]'); document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, f.getBoundingClientRect().top + window.scrollY - 200); });
  await a.evaluate(() => { document.getElementById('toast').style.display = 'none'; });
  await a.screenshot({ path: `${SHOTS}/05t2-type-dish-working.png` });
  await a.evaluate(() => { document.getElementById('toast').style.display = ''; });
  await new Promise(r => spawn(process.execPath, ['worker/run.mjs', 'check'], { env, stdio: 'inherit' }).on('exit', r));
  await a.waitForSelector('.meal:has-text("Spaghetti Bolognese") >> text=1 ingredient · check', { timeout: 15000 });
  assert(true, 'Claude worked out the ingredients for a typed dinner');
  await a.evaluate(() => { const f = document.querySelector('form[data-form=addDish]'); document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, f.getBoundingClientRect().top + window.scrollY - 200); });
  await a.evaluate(() => { document.getElementById('toast').style.display = 'none'; });
  await a.screenshot({ path: `${SHOTS}/05t3-type-dish-done.png` });
  await a.evaluate(() => { document.getElementById('toast').style.display = ''; });
  await a.locator('.meal:has-text("Spaghetti Bolognese") [data-act=viewRecipe]').click();
  await a.waitForSelector('text=Pretend step one for Spaghetti Bolognese', { timeout: 10000 });
  assert(true, 'the method is written once the ingredients are in');
  await a.goto(`${BASE}#/meals`);
  await a.fill('input[data-filter=mealList]', 'bolognese');
  assert(await a.isVisible('#mealList >> text=Spaghetti Bolognese'), 'a typed dinner joins Meals for next time');
  await a.fill('input[data-filter=mealList]', '');
}

// Settings › Recipe sites: the Guardian by default, with how the last read went; add another
await a.goto(`${BASE}#/settings`);
await a.waitForSelector('text=Recipe sites');
assert(await a.isVisible('text=1 new in the last week'), 'the Guardian is a recipe site by default, and was read');
await a.fill('input[name=url][aria-label="Recipe site address"]', 'bbcgoodfood.com');
await a.fill('input[name=name][aria-label="Name"]', 'BBC Good Food');
await a.click('form[data-form=addSource] button');
await a.waitForSelector('text=BBC Good Food');
await a.screenshot({ path: `${SHOTS}/05e-recipe-sites.png`, fullPage: true });
// Settings › Meal ideas: how many from each source; the total is their sum
assert(await a.isVisible('text=10 ideas each time'), 'ideas default to 3 from sites, 3 new, 4 cooked before');
await a.click('button[aria-label="More from recipe sites"]');
await a.waitForSelector('text=11 ideas each time');
await a.waitForSelector('#toast', { state: 'hidden' });
await a.locator('.card:has-text("ideas each time")').evaluate(el => el.scrollIntoView({ block: 'center' }));
await a.screenshot({ path: `${SHOTS}/05f-meal-ideas-mix.png` });
await a.click('button[aria-label="Fewer from recipe sites"]');
await a.waitForSelector('text=10 ideas each time');
await a.click('.btn[data-act=delSource][data-id="1"]');
await a.waitForSelector('text=BBC Good Food', { state: 'detached' });

// The shop
await a.goto(`${BASE}#/shop`);
await a.waitForSelector('text=For the meals');
assert(await a.isVisible('text=Black beans'), 'imported recipe ingredients are in the shop');
await a.screenshot({ path: `${SHOTS}/06-shop.png`, fullPage: true });
assert(await a.locator('.list li.aisle').count() > 1, 'the basket is grouped by aisle');
// Quantities change with − / + on each line, and things can be added from the Shop screen.
{
  const row = a.locator('li:has-text("Black beans")').first();
  const before = Number(await row.locator('.stepper b').innerText());
  await row.locator('button[aria-label^="One more"]').click();
  await a.waitForFunction(n => [...document.querySelectorAll('li')].some(li => li.textContent.includes('Black beans') && li.querySelector('.stepper b')?.textContent === String(n)), before + 1);
  assert(true, 'quantity raised with + on the Shop screen');
  await a.fill('form[data-form=addItem] input[name=text]', 'Oat milk x2');
  await a.press('form[data-form=addItem] input[name=text]', 'Enter');
  await a.waitForSelector('li:has-text("Oat milk") .stepper b:has-text("2")');
  assert(true, 'item added from the Shop screen, with its quantity');
}
// Skip all staples, then put them back, then untick one (which the order records as a skip)
await a.click('button:has-text("Skip all staples")');
await a.waitForSelector('button:has-text("Put back")');
assert(await a.isVisible('text=None due for this delivery'), 'skip all staples empties the staples section');
await a.click('button:has-text("Put back")');
await a.waitForSelector('button:has-text("Skip all staples")');
await a.click('details[data-toggle=staplesOpen] > summary'); // regulars start folded away
const firstStaple = await a.locator('details[data-toggle=staplesOpen] .name').first().innerText();
await a.locator('details[data-toggle=staplesOpen] input.check').first().click();
await sleep(800);
await a.screenshot({ path: `${SHOTS}/06b-shop-staples.png`, fullPage: true });
// Who gets the SMS code: Tessa, so her phone is the one told.
await b.goto(`${BASE}#/settings`);
await b.selectOption('select[data-change=codeTo]', { label: 'Tessa' });
await b.waitForSelector('text=Saved');
await a.goto(`${BASE}#/shop`);
await a.waitForSelector('button:has-text("Send to Sainsbury")');
await a.click('button:has-text("Send to Sainsbury")');
await a.waitForSelector('text=Starting the order helper');

// Worker with the pretend shop
const worker = spawn(process.execPath, ['worker/run.mjs'], { env: { ...process.env, SAINSBURYS_FAKE: '1', CLAUDE_FAKE: '1', SAINSBURYS_EMAIL: 'x', SAINSBURYS_PASSWORD: 'y', FIRESTORE_EMULATOR_HOST: 'localhost:8081', WORKER_MINUTES: '5' }, stdio: 'inherit' });
const workerDone = new Promise(r => worker.on('exit', r));

await b.goto(`${BASE}#/order`);
await b.waitForSelector('input.code', { timeout: 30000 });
assert(await b.isVisible("text=texted a 6-digit code to Tessa's phone"), 'the code screen says whose phone gets the code');
assert(await b.isVisible('text=/minutes left to enter it/'), 'the code screen counts down');
await b.screenshot({ path: `${SHOTS}/07-code.png` });
await b.fill('input.code', '123456'); await b.click('text=Send code');
await a.waitForSelector('.slots button', { timeout: 30000 });
await a.screenshot({ path: `${SHOTS}/08-slots.png`, fullPage: true });
await a.click('.slots button >> nth=0');
await a.waitForSelector('button:has-text("Approve £")', { timeout: 30000 });
await a.screenshot({ path: `${SHOTS}/09-review.png`, fullPage: true });
assert(await a.isVisible('text=not added'), 'unfound item reported');
assert(await a.isVisible('text=not your usual') && await a.isVisible('text=Instead of Sainsbury\'s Organic salted butter 250g'), 'an out-of-stock staple gets a stand-in, shown for review');
assert(!(await a.isVisible('text=organic chicken breast')), 'the full basket starts folded away');
await a.click('button[data-act=refreshTotal]');
await a.waitForSelector('button[data-act=refreshTotal]:has-text("Refresh"):not([disabled])', { timeout: 30000 });
assert(true, 'the total can be read again with Refresh');
await a.click('summary:has-text("Everything in the basket")');
assert(await a.isVisible('text=organic chicken breast'), 'meal ingredient uses the usual product (organic chicken)');
assert(await a.isVisible('li:has-text("black beans") .qty:has-text("×2")') || await a.isVisible('li:has-text("Black beans") .qty:has-text("×2")'), 'the quantity changed on the Shop screen was ordered');
assert(await a.isVisible('text=Swapped for offers'), 'cheaper swaps listed for review');
assert(await a.locator('text=/cheaper .*black beans/i').last().isVisible(), 'a cheaper equivalent was bought');
assert(await a.isVisible('text=On offer: Half Price with Nectar'), 'swap says it came from an offer');
assert(await a.isVisible('text=Instead of'), 'swap shows what it replaced');
await a.click('button:has-text("Switch back")');
await a.waitForSelector('text=Switched back from', { timeout: 30000 });
assert(!(await a.locator('text=/cheaper .*black beans/i').count()) || !(await a.locator('text=/cheaper .*black beans/i').last().isVisible()) || await a.isVisible('text=Switched back from Cheaper'), 'switch back replaced the offer product');
await a.waitForSelector('button:has-text("Approve £"):not([disabled])', { timeout: 30000 });
await a.screenshot({ path: `${SHOTS}/09b-switched-back.png`, fullPage: true });
await a.click('button:has-text("Approve")');
await a.waitForSelector('text=Order placed', { timeout: 30000 });
await a.screenshot({ path: `${SHOTS}/10-placed.png`, fullPage: true });
assert(true, 'order placed');
await workerDone;

await a.goto(`${BASE}#/list`); await sleep(1000);
assert(!(await a.isVisible('text=Olive oil')), 'ordered list items cleared');
assert(!(await a.isVisible('text=shower gel')), 'list item whose usual was gone was ordered via a search');
assert(await a.isVisible('text=Something that has nothing'), 'unfound list item kept');
await a.goto(`${BASE}#/week`); await sleep(800);
assert(await a.isVisible('a.notice:has-text("Arriving")'), 'the next shop starts, with the order shown until it arrives');
await a.screenshot({ path: `${SHOTS}/11-week-after.png`, fullPage: true });
// Recipes: the ordered dinners, with their methods, until they're cooked
await a.goto(`${BASE}#/cook`);
await a.waitForSelector('.list li:has-text("Easy chicken fajitas")');
const toCookCount = await a.locator('.list li:has(button[data-act=cooked])').count();
assert(toCookCount >= 4, `the ordered dinners are on Recipes (${toCookCount})`);
// Meals with no method saved get one (from Claude here, pretend)
await new Promise(r => spawn(process.execPath, ['worker/run.mjs', 'check'], { env: { ...env, CLAUDE_FAKE: '1' }, stdio: 'inherit' }).on('exit', r));
await a.waitForSelector('text=Method by Claude', { timeout: 15000 });
await a.screenshot({ path: `${SHOTS}/13-recipes.png`, fullPage: true });
await a.click('.list a:has-text("Easy chicken fajitas")');
await a.waitForSelector('text=Toss the chicken with the paprika and oil.');
assert(await a.isVisible('text=2 chicken breasts, sliced into strips'), 'recipe shows the page\'s ingredients with amounts');
// Scaled to how many you cook for: the page's recipe serves 4.
await a.click('.serves button[aria-label="Cook for more"]');
await a.waitForSelector('text=3 chicken breasts, sliced into strips');
assert(await a.isVisible('text=Scaled from serves 4'), 'recipe amounts scale when cooking for 5');
await a.click('.serves button[aria-label="Cook for fewer"]');
await a.waitForSelector('text=2 chicken breasts, sliced into strips');
await a.click('.method button >> nth=0');
assert(await a.locator('.method button.done').count() === 1, 'a step can be ticked off');
await a.screenshot({ path: `${SHOTS}/14-recipe.png`, fullPage: true });
await a.click('button:has-text("Cooked it")');
// Tapped by mistake: Undo is there straight away, before the questions are answered.
await a.waitForSelector('.actionbar button[data-act=uncook]');
await a.goto(`${BASE}#/cook`);
await a.click('summary:has-text("Done lately")');
await a.waitForSelector('details[open] li:has-text("Easy chicken fajitas") button[data-act=uncook]');
assert(true, 'a dinner just marked cooked can be undone from Done lately');
await a.click('details[open] li:has-text("Easy chicken fajitas") button[data-act=uncook]');
await a.waitForSelector('.list li:has-text("Easy chicken fajitas") button[data-act=cooked]');
assert(await a.locator('.list li:has(button[data-act=cooked])').count() === toCookCount, 'Undo puts the dinner back on the list');
await a.click('.list a:has-text("Easy chicken fajitas")');
await a.click('button:has-text("Cooked it")');
// Did the kids eat it, and would you make it again? (the note prompt is accepted empty)
await a.waitForSelector('.actionbar button[data-act=verdict][data-v=yes]');
await a.waitForSelector('.actionbar button[data-act=kids][data-v=no]');
await a.screenshot({ path: `${SHOTS}/14b-make-again.png` });
await a.click('.actionbar button[data-act=kids][data-v=no]');
await a.waitForSelector('.notice:has-text("Kids refused this on")');
assert(true, 'a refusal by the kids shows as a dated note on the recipe');
await a.click('.actionbar button[data-act=verdict][data-v=yes]');
await a.waitForSelector('.actionbar button:has-text("Undo")');
assert(true, 'asked whether we\'d make it again after cooking');
await a.screenshot({ path: `${SHOTS}/14c-kids-refused.png` });
await a.goto(`${BASE}#/cook`);
await a.waitForSelector('summary:has-text("Done lately")');
assert(await a.locator('.list li:has(button[data-act=cooked])').count() === toCookCount - 1, 'a cooked dinner leaves the list');
if (!(await a.$('details[open]:has(summary:has-text("Done lately"))'))) await a.click('summary:has-text("Done lately")');
assert(await a.isVisible('text=Would make again'), 'the answer shows under Done lately');
assert(await a.isVisible('text=Kids refused it'), 'the kids\' answer shows under Done lately');
{
  const other = (await a.locator('.list li:has(button[data-act=cooked]) .name').first().innerText());
  await a.click('.list a:has-text("' + other.replace(/"/g, '') + '")');
  await a.waitForSelector('text=Pretend step one');
  assert(await a.isVisible('text=Method written by Claude'), 'a meal without a page gets a method from Claude');
}
// A week later, after the next shop: last week's uncooked dinners are still there.
{
  const ctx = await browser.newContext(phone);
  await ctx.clock.install({ time: new Date(Date.now() + 7 * 864e5) });
  const c = await ctx.newPage();
  c.on('pageerror', e => console.log('PAGE ERROR', e.message));
  await c.goto(BASE);
  await signIn(c, 'Andrew Wilson', 'andrew@example.com');
  await c.goto(`${BASE}#/week`);
  await c.waitForSelector('text=still to cook from the last shop', { timeout: 15000 });
  await c.screenshot({ path: `${SHOTS}/15-next-week.png`, fullPage: true });
  await c.goto(`${BASE}#/cook`);
  await c.waitForSelector('h2:has-text("Shop for")');
  assert(await c.locator('.list li:has(button[data-act=cooked])').count() === toCookCount - 1, 'next week, last week\'s uncooked dinners are still on Recipes');
  await c.screenshot({ path: `${SHOTS}/16-recipes-next-week.png`, fullPage: true });
  await ctx.close();
}

await a.goto(`${BASE}#/staples`); await sleep(800);
assert(await a.locator('#stapleList details[open]').count() === 0, 'only the staples due are open');
await a.screenshot({ path: `${SHOTS}/05g-staples-short.png`, fullPage: true });
await a.click('summary:has-text("Not due yet")');
{
  const row = a.locator(`li:has-text("${firstStaple.replace(/"/g, '')}")`).first();
  await row.locator('summary:has-text("More")').click();
  assert(await row.locator('text=Left out 1× running').isVisible(), 'unticked staple counted as a skip');
}
assert(await a.locator('#stapleList .meta:has-text("Bought")').count() > 0, 'bought staples log the purchase date');

// Ideas nobody picked stay out of the meal library, in their own folded list.
await a.goto(`${BASE}#/meals`);
await a.waitForSelector('#mealList');
assert(!(await a.locator('#mealList li:has-text("Pretend theguardian.com recipe")').count()), 'unpicked recipe-site idea is not in the meal library');
assert(await a.locator('#mealList li:has-text("Pretend new dish")').count() === 0 || await a.locator('.meal.on:has-text("Pretend new dish")').count() > 0, 'unpicked Claude ideas are not in the meal library');
if (await a.locator('summary:has-text("Ideas you didn\'t pick")').count()) await a.click('summary:has-text("Ideas you didn\'t pick")');
await a.screenshot({ path: `${SHOTS}/05f-past-ideas.png`, fullPage: true });

// Trial run from Settings: everything up to Place order, then nothing bought.
await a.goto(`${BASE}#/settings`);
await a.click('button:has-text("Start a trial run")');
await a.waitForSelector('text=Trial run · nothing is paid');
{
  const w2 = spawn(process.execPath, ['worker/run.mjs'], { env: { ...process.env, FAKE_SLOT_GONE: '1', SAINSBURYS_FAKE: '1', CLAUDE_FAKE: '1', SAINSBURYS_EMAIL: 'x', SAINSBURYS_PASSWORD: 'y', FIRESTORE_EMULATOR_HOST: 'localhost:8081', WORKER_MINUTES: '5' }, stdio: 'inherit' });
  const w2Done = new Promise(r => w2.on('exit', r));
  await a.waitForSelector('input.code', { timeout: 30000 });
  await a.fill('input.code', '123456'); await a.click('text=Send code');
  await a.waitForSelector('.slots button', { timeout: 30000 });
  const firstSlots = await a.locator('.slots button').count();
  await a.click('.slots button >> nth=0');
  // That slot has just gone: the others are offered again.
  await a.waitForSelector('text=that slot has just gone', { timeout: 30000 });
  await a.waitForSelector('.slots button:not([disabled])');
  assert(await a.locator('.slots button').count() === firstSlots - 1, 'a slot that has gone is dropped and the rest offered again');
  await a.click('.slots button >> nth=0');
  await a.waitForSelector('button:has-text("Check out (trial")', { timeout: 30000 });
  await a.screenshot({ path: `${SHOTS}/17-trial-review.png`, fullPage: true });
  await a.click('button:has-text("Check out (trial")');
  await a.waitForSelector('h3:has-text("Trial finished")', { timeout: 30000 });
  assert(await a.isVisible('text=Nothing was paid'), 'trial run stops before Place order');
  await a.screenshot({ path: `${SHOTS}/18-trial-done.png`, fullPage: true });
  await w2Done;
  await a.goto(`${BASE}#/week`); await sleep(600);
  assert(await a.isVisible('a.notice:has-text("Arriving")'), 'a trial run doesn\'t replace the real order on Next shop');
}

// Forgot something: add the list to the placed order (worker/run.mjs amend).
{
  await a.goto(`${BASE}#/list`);
  await a.fill('input[name=text]', 'Bananas'); await a.press('input[name=text]', 'Enter');
  await a.waitForSelector('text=Bananas');
  await a.goto(`${BASE}#/week`);
  await a.click('a.notice:has-text("Arriving")');
  await a.waitForSelector('button:has-text("Add to this order")');
  await a.screenshot({ path: `${SHOTS}/19-placed-add.png`, fullPage: true });
  await a.click('button:has-text("Add to this order")');
  await a.waitForSelector('text=Adding to the order');
  const w3 = spawn(process.execPath, ['worker/run.mjs'], { env: { ...process.env, SAINSBURYS_FAKE: '1', CLAUDE_FAKE: '1', SAINSBURYS_EMAIL: 'x', SAINSBURYS_PASSWORD: 'y', FIRESTORE_EMULATOR_HOST: 'localhost:8081', WORKER_MINUTES: '5' }, stdio: 'inherit' });
  const w3Done = new Promise(r => w3.on('exit', r));
  await a.waitForSelector('input.code', { timeout: 30000 });
  await a.fill('input.code', '123456'); await a.click('text=Send code');
  await a.waitForSelector('button:has-text("Update order")', { timeout: 30000 });
  assert(await a.isVisible('text=Already in the order'), 'adding to an order shows what is already in it');
  await a.screenshot({ path: `${SHOTS}/20-amend-review.png`, fullPage: true });
  await a.click('button:has-text("Update order")');
  await a.waitForSelector('h3:has-text("Order updated")', { timeout: 30000 });
  await w3Done;
  assert(true, 'forgotten items added to a placed order');
  await a.goto(`${BASE}#/list`); await sleep(800);
  assert(!(await a.isVisible('text=Bananas')), 'items added to the order leave the list');
}

// Order history and downloading everything
await a.goto(`${BASE}#/history`);
await a.waitForSelector('text=Average shop');
assert(await a.locator('.list li.link-row').count() === 1, 'order history lists the order once (adding to it isn\'t a second order)');
await a.screenshot({ path: `${SHOTS}/21-history.png`, fullPage: true });
await a.goto(`${BASE}#/settings`);
{
  const [dl] = await Promise.all([a.waitForEvent('download'), a.click('button[data-act=exportData]')]);
  const data = JSON.parse(readFileSync(await dl.path(), 'utf8'));
  assert(data.meals?.length > 5 && data.orders?.length >= 2 && !('devices' in data), 'Download your data gives everything as one file');
}

// Booked ahead in the Sainsbury's app (with a placeholder to pass the minimum):
// the next shop is marked "already booked", and a trial run adds to that order
// instead of booking a slot, with the placeholder taken out on the review screen.
{
  await a.goto(`${BASE}#/week`);
  await a.waitForSelector('button:has-text("Pick from our meals now")');
  await a.click('button:has-text("Pick from our meals now")');
  await a.waitForSelector('.meal');
  await a.click('.meal >> nth=0');
  await a.click('.days button >> nth=2');
  await a.click('label.booked');
  await a.waitForSelector('text=This shop goes into what you booked');
  assert(await a.locator('.days button').count() === 22, 'a booked delivery can be up to three weeks ahead (today plus 21 days)');
  await a.screenshot({ path: `${SHOTS}/22-booked-ahead.png`, fullPage: true });
  await a.goto(`${BASE}#/shop`);
  await a.waitForSelector('button:has-text("Add to my Sainsbury\'s order")');
  assert(true, 'the basket sends into the booked order');
  await a.screenshot({ path: `${SHOTS}/23-booked-basket.png`, fullPage: true });
  await a.goto(`${BASE}#/settings`);
  await a.click('button:has-text("Start a trial run")');
  await a.waitForSelector('text=Trial run · nothing is paid');
  const w4 = spawn(process.execPath, ['worker/run.mjs'], { env: { ...process.env, FAKE_BOOKED: '1', SAINSBURYS_FAKE: '1', CLAUDE_FAKE: '1', SAINSBURYS_EMAIL: 'x', SAINSBURYS_PASSWORD: 'y', FIRESTORE_EMULATOR_HOST: 'localhost:8081', WORKER_MINUTES: '5' }, stdio: 'inherit' });
  const w4Done = new Promise(r => w4.on('exit', r));
  await a.waitForSelector('input.code', { timeout: 30000 });
  await a.fill('input.code', '123456'); await a.click('text=Send code');
  await a.waitForSelector('text=Already in the order', { timeout: 30000 });
  assert(await a.isVisible('text=Take out anything you only added to get over the minimum'), 'the booked order opens without choosing a slot');
  await a.screenshot({ path: `${SHOTS}/24-booked-review.png`, fullPage: true });
  await a.click('li:has-text("placeholder kitchen roll") button:has-text("Remove")');
  // (the Details log mentions it too, so look for the section going)
  await a.waitForSelector('text=Already in the order', { state: 'detached', timeout: 30000 });
  assert(true, 'the placeholder is taken out of the order');
  await a.waitForSelector('button:has-text("Check out (trial"):not([disabled])', { timeout: 30000 });
  await a.click('button:has-text("Check out (trial")');
  await a.waitForSelector('h3:has-text("Trial finished")', { timeout: 30000 });
  assert(await a.isVisible('text=your order is as it was'), 'a trial on a booked order cancels the changes');
  await w4Done;
}
// Without "already booked", an order found near the day is offered next to the slots.
{
  await a.goto(`${BASE}#/week`);
  await a.click('label.booked');
  await a.waitForSelector('text=Turn this on if you');
  await a.goto(`${BASE}#/settings`);
  await a.click('button:has-text("Start a trial run")');
  await a.waitForSelector('text=Trial run · nothing is paid');
  const w5 = spawn(process.execPath, ['worker/run.mjs'], { env: { ...process.env, FAKE_BOOKED: '1', FAKE_HELD: '1', SAINSBURYS_FAKE: '1', CLAUDE_FAKE: '1', SAINSBURYS_EMAIL: 'x', SAINSBURYS_PASSWORD: 'y', FIRESTORE_EMULATOR_HOST: 'localhost:8081', WORKER_MINUTES: '5' }, stdio: 'inherit' });
  const w5Done = new Promise(r => w5.on('exit', r));
  await a.waitForSelector('input.code', { timeout: 30000 });
  await a.fill('input.code', '123456'); await a.click('text=Send code');
  await a.waitForSelector('text=Or book a new slot', { timeout: 30000 });
  assert(await a.isVisible('text=Order 1000000002'), 'an order booked in the Sainsbury\'s app is offered alongside the slots');
  assert(await a.isVisible('text=Slot you reserved, not checked out yet'), 'a slot reserved in the Sainsbury\'s app is offered too');
  await a.screenshot({ path: `${SHOTS}/25-booked-or-slot.png`, fullPage: true });
  await a.click('button:has-text("Add to this order")');
  await a.waitForSelector('text=Already in the order', { timeout: 30000 });
  await a.click('button.btn.outline.danger[data-act=cancelOrder]');
  await a.waitForSelector('h3:has-text("Cancelled")', { timeout: 30000 });
  await w5Done;
  assert(true, 'adding to a booked order can be cancelled');
}

const d = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
// Orders placed outside the app (worker/outside.mjs). Two staples are made to
// look bought a while ago (the e2e order just bought everything), then the
// pretend shop has an order from yesterday with one of them in it.
{
  const API = 'http://localhost:8081/v1/projects/weekly-shop-177b1/databases/(default)/documents';
  const auth = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
  const hid = (await (await fetch(`${API}/households`, { headers: auth })).json()).documents[0].name.split('/').pop();
  const old = d(-10);
  for (const uid of ['9000003', '9000004']) {
    const res = await fetch(`${API}/households/${hid}/staples/${uid}?updateMask.fieldPaths=last_bought&updateMask.fieldPaths=every_days&updateMask.fieldPaths=skipped_on&updateMask.fieldPaths=skips`, { method: 'PATCH', headers: auth, body: JSON.stringify({ fields: { last_bought: { stringValue: old }, every_days: { integerValue: '7' }, skips: { integerValue: '0' } } }) });
    if (!res.ok) throw new Error(`Couldn't change staple ${uid}: ${res.status}`);
  }
  const outEnv = (uids, no) => ({ ...process.env, FAKE_OUTSIDE: uids, FAKE_OUTSIDE_NO: no, SAINSBURYS_FAKE: '1', CLAUDE_FAKE: '1', SAINSBURYS_EMAIL: 'x', SAINSBURYS_PASSWORD: 'y', FIRESTORE_EMULATOR_HOST: 'localhost:8081', WORKER_MINUTES: '5' });
  // Settings › Check Sainsbury's for other orders
  await a.goto(`${BASE}#/settings`);
  await a.click('button:has-text("Check Sainsbury\'s for other orders")');
  await a.waitForSelector('h1:has-text("Orders placed outside the app")');
  const w6 = spawn(process.execPath, ['worker/run.mjs'], { env: outEnv('9000004,9999999', '1000000004'), stdio: 'inherit' });
  const w6Done = new Promise(r => w6.on('exit', r));
  await a.waitForSelector('input.code', { timeout: 30000 });
  await a.fill('input.code', '123456'); await a.click('text=Send code');
  await a.waitForSelector('h3:has-text("Checked your Sainsbury\'s orders")', { timeout: 30000 });
  await w6Done;
  assert(await a.isVisible('text=1 staple in it now counts as bought'), 'a check counts the staples in an order placed outside the app');
  await a.screenshot({ path: `${SHOTS}/26-outside-check.png`, fullPage: true });
  await a.goto(`${BASE}#/staples`);
  await a.waitForSelector('[data-group=not_due] .meta:has-text("(outside the app)")', { state: 'attached' });
  assert(await a.locator('[data-group=not_due] li:has-text("Bananas")').count() === 1, 'the staple shows it was bought outside the app, and is not due (even an every-week one)');
  // An order run finds another one, leaves bread out, and it can be put back.
  await a.goto(`${BASE}#/settings`);
  await a.click('button:has-text("Start a trial run")');
  await a.waitForSelector('text=Trial run · nothing is paid');
  const w7 = spawn(process.execPath, ['worker/run.mjs'], { env: outEnv('9000003', '1000000005'), stdio: 'inherit' });
  const w7Done = new Promise(r => w7.on('exit', r));
  await a.waitForSelector('input.code', { timeout: 30000 });
  await a.fill('input.code', '123456'); await a.click('text=Send code');
  await a.waitForSelector('.slots button', { timeout: 30000 });
  await a.click('.slots button >> nth=0');
  await a.waitForSelector('text=Left out, bought lately', { timeout: 30000 });
  assert(await a.isVisible('li:has-text("Wholemeal bread") button:has-text("Put it back")'), 'an order run leaves out a staple an outside order bought');
  assert(!(await a.isVisible('.notice.warn:has-text("not added") >> text=Wholemeal bread')), 'it isn\'t reported as not added');
  await a.screenshot({ path: `${SHOTS}/27-outside-left-out.png`, fullPage: true });
  await a.click('li:has-text("Wholemeal bread") button:has-text("Put it back")');
  await a.waitForSelector('text=Left out, bought lately', { state: 'detached', timeout: 30000 });
  await a.click('summary:has-text("Everything in the basket")');
  assert(await a.isVisible('text=9000003') || await a.locator('.list li:has-text("9000003")').count() > 0, 'put back adds it to the basket');
  await a.click('button.btn.outline.danger[data-act=cancelOrder]');
  await a.waitForSelector('h3:has-text("Cancelled")', { timeout: 30000 });
  await w7Done;
}

// Holiday mode
await a.goto(`${BASE}#/settings`);
await a.fill('form[data-form=addAway] input[name=from]', d(0));
await a.fill('form[data-form=addAway] input[name=to]', d(10));
await a.click('form[data-form=addAway] button');
await a.waitForSelector('text=Holiday added');
await a.goto(`${BASE}#/week`); await sleep(600);
assert(await a.isVisible('text=Holiday mode'), 'away banner shows');
await a.screenshot({ path: `${SHOTS}/12-holiday.png`, fullPage: true });
// Nothing on any screen pushes the page sideways on a phone.
for (const r of ['week', 'shop', 'list', 'cook', 'meals', 'staples', 'settings', 'history', 'order']) {
  await a.goto(`${BASE}#/${r}`); await sleep(500);
  const wide = await a.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(process.env.WIDE || wide <= 0, `${r} fits the screen width`);
}
await browser.close();
console.log('All good');
