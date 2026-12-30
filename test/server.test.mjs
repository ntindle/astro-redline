import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { serve } from '../server.mjs';
import { after, folder, live, PIXEL, post, raw } from './helpers.mjs';

const PORT = 4390;
const TAG = '<script src="/_redline/page.js" defer></script>';
const HTML = '<!doctype html><title>Hello</title><body><h1>Hello</h1></body></html>';
const SITE = {
	'site/index.html': HTML,
	'site/about.html': '<h1>About</h1>',
	'site/docs/index.html': HTML,
	'site/own.html': `<body>${TAG}</body>`,
	'site/style.css': 'body { color: red } /* </body> */',
	'site/data.json': '{"html":"</body>"}',
	'site/picture.png': PIXEL,
	'site/.env': 'SECRET=1',
	'secret.txt': 'secret',
	'site-two/index.html': 'secret',
};

const start = async (t, { marks = '.redline/annotations.json', ...options } = {}, files = {}) => {
	const dir = await folder(t, { ...SITE, ...files });
	const file = path.join(dir, marks);
	const server = await serve({ root: path.join(dir, 'site'), file, port: PORT, ...options });
	after(t, () => server.close());
	return { dir, file };
};
const marksNow = async () => JSON.parse((await raw(PORT, '/_redline/marks')).text);

test('pages get the script, other files stay as they are', async t => {
	await start(t);
	for (const at of ['/', '/index.html', '/docs/']) {
		const page = await raw(PORT, at);
		assert.equal(page.status, 200);
		assert.match(page.headers['content-type'], /^text\/html/);
		assert.equal(page.text, HTML.replace('</body>', `${TAG}\n</body>`));
		assert.equal(Number(page.headers['content-length']), page.body.length);
	}
	assert.ok((await raw(PORT, '/about.html')).text.includes(TAG), 'a page without a body tag gets it at the end');
	assert.equal((await raw(PORT, '/about')).text, (await raw(PORT, '/about.html')).text);
	assert.equal((await raw(PORT, '/own.html')).text, SITE['site/own.html'], 'a page that has it already is left alone');
	assert.equal((await raw(PORT, '/style.css')).text, SITE['site/style.css']);
	assert.equal((await raw(PORT, '/data.json')).text, SITE['site/data.json']);
	assert.deepEqual((await raw(PORT, '/picture.png')).body, PIXEL);

	const script = await raw(PORT, '/_redline/page.js');
	assert.equal(script.status, 200);
	assert.match(script.headers['content-type'], /javascript/);
	assert.match(script.text, /^window\.__redlineConfig = \{"outside":false.*\};\n/);
});

test('the bytes of a page in another encoding are kept', async t => {
	await start(t, {}, { 'site/latin.html': Buffer.from('<body>caf\xe9</body>', 'latin1') });
	assert.deepEqual((await raw(PORT, '/latin.html')).body, Buffer.from(`<body>caf\xe9${TAG}\n</body>`, 'latin1'));
});

test('the script can be left out', async t => {
	await start(t, { inject: false, name: 'Ada', on: true });
	assert.equal((await raw(PORT, '/')).text, HTML);
	assert.match((await raw(PORT, '/_redline/page.js')).text, /"on":true,"name":"Ada"/);
});

test('a folder gets its slash, and a page that did not change is not sent again', async t => {
	await start(t);
	const moved = await raw(PORT, '/docs?a=1');
	assert.deepEqual([moved.status, moved.headers.location], [301, '/docs/?a=1']);
	assert.equal((await raw(PORT, '/.//docs')).headers.location, '/docs/', 'never to another site');
	const { headers } = await raw(PORT, '/');
	assert.equal((await raw(PORT, '/', { headers: { 'if-none-match': headers.etag } })).status, 304);
	const head = await raw(PORT, '/', { method: 'HEAD' });
	assert.deepEqual([head.status, head.text], [200, '']);
	assert.equal((await raw(PORT, '/', { method: 'DELETE' })).status, 405);
	assert.equal((await raw(PORT, '/nothing-here')).status, 404);
});

test('no path leads out of the folder, to hidden files or to the marks', async t => {
	const { dir } = await start(t, { marks: 'site/marks/list.json' });
	await post(PORT, 'marks', { event: 'add', payload: { id: 'a', note: 'Hello' } });
	await mkdir(path.join(dir, 'site', '.redline'));
	await writeFile(path.join(dir, 'site', '.redline', 'share-key'), 'secret');
	await writeFile(path.join(dir, 'site', 'marks', 'share-key'), 'secret');
	await writeFile(path.join(dir, 'site', 'marks', 'page.txt'), 'fine');
	const linked = await symlink(path.join(dir, 'site-two'), path.join(dir, 'site', 'link'), 'junction').then(
		() => ['/link/', '/link/index.html'],
		() => [],
	);
	const refused = [
		'/../secret.txt',
		'/..%2fsecret.txt',
		'/%2e%2e/secret.txt',
		'/%2e%2e%2fsecret.txt',
		'/..%5csecret.txt',
		'/docs/..%2f..%2fsecret.txt',
		'/..%2fsite-two/',
		'/..%2fsite-two%2findex.html',
		'//secret.txt',
		'/%00',
		'/index.html%00.png',
		'/%',
		'/C:%5cWindows%5cwin.ini',
		'/.env',
		'/%2eenv',
		'/.env%3a%3a$DATA',
		'/.redline/share-key',
		'/REDLIN~1/share-key', // the short name Windows gives .redline
		'/marks/list.json',
		'/marks/LIST.json',
		'/marks/journal.jsonl',
		'/marks/share-key',
		'/marks/share-key%3a%3a$DATA',
		'/marks/backup/',
		...linked,
	];
	for (const target of refused) {
		const res = await raw(PORT, target);
		assert.deepEqual([res.status, res.text], [404, 'Not found'], target);
	}
	assert.equal((await raw(PORT, '/marks/page.txt')).text, 'fine');
});

test('marks over HTTP: bad requests are refused and a good one is saved', async t => {
	const { file } = await start(t);
	const json = { 'content-type': 'application/json' };
	const body = JSON.stringify({ event: 'add', payload: { id: 'a', note: 'Hello' } });
	assert.equal((await raw(PORT, '/_redline/marks', { method: 'POST', headers: { 'content-type': 'text/plain' }, body })).status, 415, 'what another site could send');
	assert.equal((await raw(PORT, '/_redline/marks', { method: 'POST', headers: json, body: 'nope' })).status, 400);
	assert.equal((await post(PORT, 'marks', { event: 'toString' })).status, 400);
	assert.equal((await post(PORT, 'marks', { event: 'add', payload: { note: 'x'.repeat(200_000) } })).status, 413);
	assert.equal((await raw(PORT, '/_redline/nothing')).status, 404);
	assert.deepEqual(await marksNow(), []);

	const res = await raw(PORT, '/_redline/marks', { method: 'POST', headers: json, body });
	assert.equal(res.status, 200);
	assert.deepEqual(JSON.parse(res.text), JSON.parse(await readFile(file, 'utf8')));
	assert.equal((await marksNow())[0].note, 'Hello');
	await post(PORT, 'marks', { event: 'add', payload: { id: 'b', outside: true } });
	assert.ok(!('outside' in (await marksNow())[1]), 'a page has no say in which door it came through');
});

test('an open page hears of changes, of edits to the file, and of who is here', async t => {
	const { file } = await start(t);
	const ada = live(PORT, '?as=Ada&page=/');
	after(t, ada.close);
	assert.deepEqual(await ada.next('message'), []);
	const ben = live(PORT, `?as=Ben&page=${encodeURIComponent('/docs/')}`);
	after(t, ben.close);
	const both = [
		{ name: 'Ada', page: '/' },
		{ name: 'Ben', page: '/docs/' },
	];
	assert.deepEqual(await ada.next('people', l => l.length === 2), both);

	await post(PORT, 'marks', { event: 'add', payload: { id: 'a', note: 'Hello', by: 'Ben' } });
	assert.equal((await ada.next('message', l => l.length === 1))[0].by, 'Ben');
	const list = JSON.parse(await readFile(file, 'utf8'));
	await writeFile(file, JSON.stringify([{ ...list[0], status: 'done' }]));
	assert.equal((await ada.next('message', l => l[0]?.status === 'done')).length, 1);

	const left = ada.next('people', l => l.length === 1 && ben.closed);
	ben.closed = true;
	ben.close();
	assert.deepEqual(await left, both.slice(0, 1));
});

test('without its flags there is nothing to share', async t => {
	await start(t, { run: () => assert.fail('no command may run') });
	assert.deepEqual(JSON.parse((await raw(PORT, '/_redline/share')).text), { available: false });
	assert.equal((await post(PORT, 'share', { on: true })).status, 409);
});
