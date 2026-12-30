import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { after, folder, post, raw } from './helpers.mjs';

const PORT = 4395;
const NOBODY = 4397; // nothing listens here
const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));

const start = (args, options) => {
	const child = spawn(process.execPath, [CLI, ...args], options);
	const out = { child, text: '' };
	for (const s of [child.stdout, child.stderr]) s.on('data', d => (out.text += d));
	out.done = new Promise(done => child.on('close', code => done({ code, text: out.text })));
	return out;
};
const run = (args, options) => start(args, options).done;

test('serve a folder and reply to its notes', async t => {
	const dir = await folder(t, { 'site/index.html': '<h1>Hello</h1>' });
	const server = start(['serve', 'site', '--port', String(PORT)], { cwd: dir });
	after(t, () => {
		server.child.kill();
		return server.done;
	});
	for (let i = 0; i < 100 && !server.text.includes('Marks are saved in'); i++) await new Promise(done => setTimeout(done, 50));
	assert.match(server.text, /site is at http:\/\/127\.0\.0\.1:4395\//);
	assert.ok(server.text.includes(path.join('.redline', 'annotations.json')));
	assert.match((await raw(PORT, '/')).text, /page\.js/);

	await post(PORT, 'marks', { event: 'add', payload: { id: 'a', page: '/', note: 'Shorter', by: 'Ada' } });
	await post(PORT, 'marks', { event: 'add', payload: { id: 'b', page: '/', note: 'Bigger', by: 'Ada' } });
	await post(PORT, 'marks', { event: 'say', payload: { id: 'b', by: 'Ben', text: 'Much bigger' } });
	const file = path.join(dir, 'answers.json');
	await writeFile(file, JSON.stringify([{ n: 1, reply: 'Done.' }, { n: 2, reply: 'How big?', status: 'open' }]));
	const url = ['--url', `http://127.0.0.1:${PORT}`];
	const reply = (...more) => run(['reply', file, ...url, ...more]);
	const marks = async () => JSON.parse((await raw(PORT, '/_redline/marks')).text);

	assert.equal((await reply('--dry')).code, 0);
	assert.equal((await marks())[0].reply, null, 'a dry run sends nothing');
	const sent = await reply('--as', 'Helper');
	assert.equal(sent.code, 0, sent.text);
	assert.match(sent.text, /1 open: #2 \(Ada\)/);
	const [a, b] = await marks();
	assert.deepEqual([a.reply, a.replyBy, a.status], ['Done.', 'Helper', 'done']);
	assert.deepEqual([b.reply, b.status, b.thread.length], [null, 'open', 2]);
	assert.deepEqual([b.thread[1].by, b.thread[1].text, b.thread[1].answer], ['Helper', 'How big?', true]);
	assert.match((await reply()).text, /#1: already answered\r?\n#2: already answered/);
	assert.equal((await marks())[1].thread.length, 2);

	await writeFile(file, JSON.stringify([{ n: 9, reply: 'Hm' }]));
	assert.equal((await reply()).code, 1);
	const share = await run(['share', 'on', ...url]);
	assert.equal(share.code, 1);
	assert.match(share.text, /started without/);
	const busy = await run(['serve', 'site', '--port', String(PORT)], { cwd: dir });
	assert.equal(busy.code, 1);
	assert.match(busy.text, /port 4395 is already in use/);
});

test('share prints the link once it works', async t => {
	let on = false;
	const server = http.createServer((req, res) => {
		if (req.method === 'POST') on = true;
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify({ available: true, on, ready: on, link: 'https://box.example.net/?k=key' }));
	});
	await new Promise(done => server.listen(PORT + 1, '127.0.0.1', done));
	after(t, () => server.close());
	const share = (...args) => run(['share', ...args, '--url', `http://127.0.0.1:${PORT + 1}`]);
	assert.match((await share()).text, /closed/);
	assert.match((await share('on')).text, /Open: https:\/\/box\.example\.net\/\?k=key/);
});

test('mistakes on the command line are named', async () => {
	const says = async (args, what, code = 1) => {
		const r = await run(args);
		assert.equal(r.code, code, args.join(' '));
		assert.match(r.text, what);
	};
	await says([], /astro-redline serve/, 0);
	await says(['serve', '--help'], /--outside-port/, 0);
	await says(['dance'], /no command "dance"/);
	await says(['serve', '--prot', '1'], /--prot/);
	await says(['serve', '--port', 'abc'], /port number/);
	await says(['serve', '--funnel', '8443'], /needs --outside-port/);
	await says(['serve', '--outside-port', String(NOBODY), '--funnel', '22'], /443, 8443, 10000/);
	await says(['serve', '--port', String(NOBODY), '--outside-port', String(NOBODY)], /another port/);
	await says(['reply'], /one file/);
	await says(['share', 'maybe'], /on or off/);
	await says(['share', '--url', `http://127.0.0.1:${NOBODY}`], /no server is running there/);
});
