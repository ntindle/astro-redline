import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { serve } from '../server.mjs';
import { after, folder, live, post, raw } from './helpers.mjs';

const PORT = 4392;
const OUTSIDE = 4393;

const start = async (t, options = {}) => {
	const dir = await folder(t, { 'site/index.html': '<h1>Hello</h1>', 'site/docs/index.html': '<h1>Docs</h1>' });
	const said = [];
	const settings = {
		root: path.join(dir, 'site'),
		file: path.join(dir, '.redline', 'annotations.json'),
		port: PORT,
		outsidePort: OUTSIDE,
		log: line => said.push(line),
		run: () => assert.fail('no command may run'),
		reachable: () => assert.fail('nothing may leave this machine'),
		...options,
	};
	const server = await serve(settings);
	after(t, () => server.close());
	const key = (await readFile(server.keyFile, 'utf8')).trim();
	return { key, said, server, settings, cookie: { cookie: `redline_key=${key}` } };
};
const parsed = async request => JSON.parse((await request).text);

test('without the key, everything is not found', async t => {
	const { key, said, server, settings } = await start(t);
	assert.ok(key.length >= 32);
	const wrong = 'x'.repeat(key.length);
	const add = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"event":"add","payload":{}}' };
	const tries = [
		['/'],
		['/docs'],
		['/nothing'],
		['//'],
		['/_redline/page.js'],
		['/_redline/marks'],
		['/_redline/events'],
		['/_redline/share'],
		[`/?k=${wrong}`],
		['/?k='],
		['/', { headers: { cookie: `redline_key=${wrong}` } }],
		['/', { headers: { cookie: 'redline_key=%' } }],
		['/', { method: 'DELETE' }],
		['/_redline/marks', add],
	];
	for (const [target, options] of tries) {
		const res = await raw(OUTSIDE, target, options);
		assert.deepEqual([res.status, res.text], [404, 'Not found'], target);
	}
	assert.deepEqual(await parsed(raw(PORT, '/_redline/marks')), [], 'and nothing was written');
	assert.ok(!said.join('\n').includes(key), 'the key is never logged');

	await server.close();
	const again = await serve(settings);
	after(t, () => again.close());
	assert.equal((await raw(OUTSIDE, '/', { headers: { cookie: `redline_key=${key}` } })).status, 200, 'the key is made once');
});

test('the link lets someone in, and leaves the address clean', async t => {
	const { key } = await start(t);
	const res = await raw(OUTSIDE, `/docs/?a=1&k=${key}&as=Ada%20L`);
	assert.deepEqual([res.status, res.headers.location], [302, '/docs/?a=1']);
	const set = res.headers['set-cookie'];
	assert.equal(set.length, 2);
	for (const c of set) assert.match(c, /; HttpOnly; .*SameSite=Lax; Secure$/);
	const cookie = set.map(c => c.split(';')[0]).join('; ');
	const page = await raw(OUTSIDE, '/docs/', { headers: { cookie } });
	assert.equal(page.status, 200);
	assert.match(page.headers['x-robots-tag'], /noindex/);
	assert.equal(page.headers['referrer-policy'], 'no-referrer');
	const script = (await raw(OUTSIDE, '/_redline/page.js', { headers: { cookie } })).text;
	assert.match(script, /"outside":true.*"suggest":"Ada L"/);
	assert.ok(!script.includes(key));
	assert.equal((await raw(OUTSIDE, `/.//example.com/?k=${key}`)).headers.location, '/example.com/', 'never to another site');
});

test('with the key, marks can be made, and they say they came from outside', async t => {
	const { cookie } = await start(t);
	await post(PORT, 'marks', { event: 'add', payload: { id: 'in', note: 'Mine', by: 'Ada' } });
	assert.equal((await post(OUTSIDE, 'marks', { event: 'add', payload: { id: 'out', by: 'Ada', outside: false } }, cookie)).status, 200);
	const list = await parsed(post(OUTSIDE, 'marks', { event: 'remove', payload: { id: 'in' } }, cookie));
	assert.deepEqual(list.map(a => [a.id, a.outside === true]), [['in', false], ['out', true]]);

	const inside = live(PORT, '?as=Ada&page=/');
	after(t, inside.close);
	await inside.next('people');
	const outside = live(OUTSIDE, '?as=Ada&page=/docs/', cookie);
	after(t, outside.close);
	assert.deepEqual(await inside.next('people', l => l.length === 2), [
		{ name: 'Ada', page: '/' },
		{ name: 'Ada', page: '/docs/', outside: true },
	]);

	assert.equal((await raw(OUTSIDE, '/_redline/share', { headers: cookie })).status, 404, 'the switch is not offered here');
	assert.equal((await post(OUTSIDE, 'share', { on: true }, cookie)).status, 404);
});

// A stand-in for the tailscale command: it remembers what it was asked, and what is on.
const HOST = 'box.example.net';
const fakeTailscale = (config = {}) => {
	const calls = [];
	const run = async (cmd, args) => {
		assert.equal(cmd, 'tailscale');
		calls.push(args.join(' '));
		const says = value => ({ ok: true, out: value ? JSON.stringify(value) : '', err: '' });
		if (args[0] === 'status') return says({ Self: { DNSName: `${HOST}.` } });
		if (args[0] === 'serve') return says(config);
		const at = `${HOST}:8443`;
		if (args.includes('off')) for (const k of Object.keys(config)) delete config[k];
		else Object.assign(config, { Web: { [at]: { Handlers: { '/': { Proxy: args.at(-1) } } } }, AllowFunnel: { [at]: true } });
		return says();
	};
	return { calls, run };
};

test('the Funnel is switched on and off, and the link waits until it answers', async t => {
	const { run, calls } = fakeTailscale();
	let answers = false;
	const reachable = async (host, port) => {
		assert.deepEqual([host, port], [HOST, 8443]);
		return answers;
	};
	const { key } = await start(t, { funnel: 8443, run, reachable });
	const look = () => parsed(raw(PORT, '/_redline/share?as=Ada'));
	assert.equal((await look()).on, false);
	assert.equal((await post(PORT, 'share', { on: 'yes' })).status, 400);
	const state = await parsed(post(PORT, 'share', { on: true, as: 'Ada' }));
	assert.deepEqual(state, { available: true, on: true, ready: false, link: `https://${HOST}:8443/?k=${key}&as=Ada` });
	assert.ok(calls.includes(`funnel --bg --https=8443 http://127.0.0.1:${OUTSIDE}`));
	answers = true;
	assert.equal((await look()).ready, true);
	assert.equal((await parsed(post(PORT, 'share', { on: false }))).on, false);
	assert.ok(calls.includes('funnel --https=8443 off'));
});

test('a port that serves something else is left alone', async t => {
	const { run, calls } = fakeTailscale({ Web: { [`${HOST}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } });
	await start(t, { funnel: 8443, run });
	for (const on of [true, false]) {
		const state = await parsed(post(PORT, 'share', { on }));
		assert.equal(state.on, false);
		assert.match(state.error, /something else/);
	}
	assert.ok(!calls.some(c => c.startsWith('funnel')));
});

test('without an answer from Tailscale nothing is switched', async t => {
	const calls = [];
	const run = async (cmd, args) => {
		calls.push(args[0]);
		return { ok: false, out: '', err: 'not running' };
	};
	await start(t, { funnel: 8443, run });
	const state = await parsed(post(PORT, 'share', { on: true }));
	assert.equal(state.available, false);
	assert.match(state.error, /did not answer/);
	assert.ok(!calls.includes('funnel'));
});
