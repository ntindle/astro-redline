// Marks up a page in a real browser, the way two people would. It needs Playwright, which this package doesn't bring:
//   node test/browser.mjs
//   NODE_PATH=/path/to/node_modules REDLINE_CHROMIUM=/path/to/chromium node test/browser.mjs
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serve } from '../server.mjs';

let chromium;
try {
	({ chromium } = createRequire(import.meta.url)('playwright'));
} catch (err) {
	if (err.code !== 'MODULE_NOT_FOUND') throw err;
	console.log('skipped: Playwright is not installed');
	process.exit(0);
}

const BASE = 'http://127.0.0.1:4398';
const OUTSIDE = 'http://127.0.0.1:4399';
const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Hello</title>
<body style="margin: 40px; font: 16px sans-serif">
<h1 id="title">Hello</h1>
<p id="words">A page with a few words on it.</p>
<p><a id="link" href="/second/">The second page</a></p>
<img id="picture" src="/picture.svg" alt="Two squares" width="400" height="200">
<p data-redline-skip><button id="own" onclick="this.textContent = 'Pressed'">Press</button></p>
<p>
<button id="red" data-redline-pick="color" data-redline-value="red">Red</button>
<button id="blue" data-redline-pick="color" data-redline-value="blue">Blue</button>
</p>
</body>
</html>`;
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="200" height="200" fill="#888"/><rect x="200" width="200" height="200" fill="#ccc"/></svg>';

let failed = 0;
const check = (what, pass, more = '') => {
	if (!pass) failed++;
	console.log(`${pass ? 'pass' : 'FAIL'}  ${what}${pass || more === '' ? '' : `  (${more})`}`);
};
// Waits for something to become true, and says whether it did.
const until = async (ok, ms = 5000) => {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (await ok()) return true;
		await new Promise(done => setTimeout(done, 50));
	}
	return false;
};

const dir = await mkdtemp(path.join(tmpdir(), 'redline-browser-'));
let server;
let browser;
try {
	await mkdir(path.join(dir, 'site', 'second'), { recursive: true });
	await writeFile(path.join(dir, 'site', 'index.html'), PAGE);
	await writeFile(path.join(dir, 'site', 'second', 'index.html'), '<!doctype html><title>Second</title><h1>Second</h1>');
	await writeFile(path.join(dir, 'site', 'picture.svg'), PICTURE);
	const settings = { root: path.join(dir, 'site'), file: path.join(dir, '.redline', 'annotations.json'), port: 4398, outsidePort: 4399 };
	server = await serve(settings);
	browser = await chromium.launch({ executablePath: process.env.REDLINE_CHROMIUM || undefined });

	const marks = async () => (await fetch(`${BASE}/_redline/marks`)).json();
	const errors = [];
	const reader = async (name, url = BASE) => {
		const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
		const page = await context.newPage();
		page.setDefaultTimeout(5000);
		page.on('pageerror', err => errors.push(`${name}: ${err.message}`));
		await page.goto(`${url}/`);
		const ui = selector => page.locator(`redline-ui ${selector}`);
		return { page, ui, pins: () => ui('.pin:not(.new)').count() };
	};
	const introduce = async (r, name) => {
		await r.ui('.ask input').fill(name);
		await r.ui('.ask button').click();
	};
	const note = async (r, words) => {
		await r.ui('.pop textarea.note').fill(words);
		await r.page.keyboard.press('Control+Enter');
	};

	const ada = await reader('Ada');
	check('someone new is asked for their name', await until(async () => (await ada.ui('.ask').count()) === 1));
	await introduce(ada, 'Ada');
	check('and the question is gone once it is answered', (await ada.ui('.ask').count()) === 0);
	await ada.page.click('#own');
	check('with marking up off, the page works as usual', (await ada.page.textContent('#own')) === 'Pressed' && !(await ada.ui('.pop').isVisible()));

	await ada.ui('.toggle').click();
	await ada.page.click('#words');
	check('a click on words opens a note', await ada.ui('.pop').isVisible());
	await note(ada, 'Say it shorter');
	check('the note is saved', await until(async () => (await marks()).some(a => a.note === 'Say it shorter' && a.by === 'Ada' && a.selector === '#words')), JSON.stringify(await marks()));
	check('its pin shows', await until(async () => (await ada.pins()) === 1), `${await ada.pins()} pins`);
	await ada.page.reload();
	check('after a reload the pin is back', await until(async () => (await ada.pins()) === 1), `${await ada.pins()} pins`);
	check('and the name is not asked again', (await ada.ui('.ask').count()) === 0);

	await ada.page.click('#picture', { position: { x: 100, y: 50 } });
	await note(ada, 'This corner');
	check('a click on a picture saves the spot', await until(async () => (await marks()).some(a => a.note === 'This corner' && Math.abs(a.x - 0.25) < 0.01 && Math.abs(a.y - 0.25) < 0.01)), JSON.stringify((await marks()).at(-1)));
	const picture = await ada.page.locator('#picture').boundingBox();
	const pin = (await until(async () => (await ada.ui('.pin.spot').count()) === 1)) && (await ada.ui('.pin.spot').boundingBox());
	check('and its pin is on that spot', pin && Math.abs(pin.x - picture.x - 100) < 25 && Math.abs(pin.y - picture.y - 50) < 25, JSON.stringify({ pin, picture }));

	await ada.page.click('#own');
	check('an area that takes no marks takes none', !(await ada.ui('.pop').isVisible()));
	await ada.page.click('#link');
	check('a click on a link opens a note, not the link', (await ada.ui('.pop').isVisible()) && ada.page.url() === `${BASE}/`, ada.page.url());
	await ada.page.keyboard.press('Escape');
	await ada.page.click('#red');
	check('a pick is saved and shown', (await until(async () => (await marks()).some(a => a.pick && a.group === 'color' && a.value === 'red'))) && (await ada.page.getAttribute('#red', 'aria-pressed')) === 'true');

	const ben = await reader('Ben');
	await introduce(ben, 'Ben');
	check('Ada sees that Ben is here', await until(async () => /Ben/.test((await ada.ui('.here').textContent()) ?? '')), await ada.ui('.here').textContent());
	await ben.ui('.toggle').click();
	check('Ben sees both of Ada’s pins', await until(async () => (await ben.ui('.pin.theirs').count()) === 2), `${await ben.pins()} pins`);
	await ben.page.click('#title');
	await note(ben, 'A better title');
	check('Ben’s mark arrives on Ada’s page without a reload', await until(async () => (await ada.ui('.pin.theirs').count()) === 1), `${await ada.pins()} pins`);
	check('and Ada’s pick is shown to Ben by name', (await ben.page.getAttribute('#red', 'data-redline-picked-by')) === 'Ada' && (await ben.page.getAttribute('#red', 'aria-pressed')) === 'false');
	await ada.ui('.pin.theirs').click();
	check('Ada can read Ben’s note but not delete it', (await ada.ui('.pop .words').textContent()) === 'A better title' && !/Delete/.test(await ada.ui('.pop .actions').textContent()));
	await ada.ui('.pop textarea.say').fill('Like what?');
	await ada.ui('.pop .primary').click();
	check('Ada’s reply is saved under it', await until(async () => (await marks()).some(a => a.thread?.[0]?.by === 'Ada' && a.thread[0].text === 'Like what?')));

	await server.close();
	await ada.page.click('#words');
	await note(ada, 'Written while the server is away');
	check('a note that can’t be saved says so', await until(() => ada.ui('.warn').isVisible()));
	server = await serve(settings);
	await ada.page.reload();
	check('and is sent once the server is back', await until(async () => (await marks()).some(a => a.note === 'Written while the server is away'), 12000));
	check('and Ben’s page, left open all along, hears of it', await until(async () => (await ben.pins()) === 4, 12000), `${await ben.pins()} pins`);

	const stranger = await browser.newContext().then(c => c.newPage());
	const refused = await stranger.goto(`${OUTSIDE}/`);
	check('the outside door without the key says Not found', refused.status() === 404 && (await refused.text()) === 'Not found', String(refused.status()));
	const key = (await readFile(server.keyFile, 'utf8')).trim();
	await stranger.goto(`${OUTSIDE}/?k=${key}&as=Cy`);
	check('with the key it opens, and the key is gone from the address', stranger.url() === `${OUTSIDE}/` && (await stranger.textContent('#title')) === 'Hello', stranger.url().replace(key, '<key>'));
	check('and the name from the link is in the box', await until(async () => (await stranger.locator('redline-ui .ask input').inputValue({ timeout: 1000 }).catch(() => '')) === 'Cy'));
	check('no errors on the pages', errors.length === 0, errors.join(' | '));
} catch (err) {
	check('the walk through the page got to the end', false, err.message.split('\n')[0]);
} finally {
	await browser?.close();
	await server?.close();
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
