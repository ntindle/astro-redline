import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const stacks = new WeakMap();
/** Runs `fn` when the test is over, the latest first: a server has to stop before its folder can go. */
export function after(t, fn) {
	if (!stacks.has(t)) {
		stacks.set(t, []);
		t.after(async () => {
			for (const f of stacks.get(t).reverse()) await f();
		});
	}
	stacks.get(t).push(fn);
}

/** A folder of its own for one test, gone afterwards. `files` maps a path to what is in it. */
export async function folder(t, files = {}) {
	const dir = await mkdtemp(path.join(tmpdir(), 'redline-test-'));
	after(t, () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
	for (const [name, content] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
		await writeFile(path.join(dir, name), content);
	}
	return dir;
}

/** A request whose path goes out exactly as written: fetch would tidy `..` away first. */
export const raw = (port, target, { method = 'GET', headers = {}, body } = {}) =>
	new Promise((done, fail) => {
		const req = http.request({ host: '127.0.0.1', port, path: target, method, headers, agent: false }, res => {
			const chunks = [];
			res.on('data', c => chunks.push(c));
			res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), text: Buffer.concat(chunks).toString() }));
		});
		req.on('error', fail);
		req.end(body);
	});

export const post = (port, what, value, headers = {}) =>
	raw(port, `/_redline/${what}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });

/** The live line a page keeps open. `next(event, ok)` waits for the next message that is `ok`. */
export function live(port, query = '', headers = {}) {
	const messages = [];
	let wake = () => {};
	const req = http.get({ host: '127.0.0.1', port, path: `/_redline/events${query}`, headers, agent: false }, res => {
		let rest = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			const parts = (rest + chunk).split('\n\n');
			rest = parts.pop();
			for (const part of parts) {
				const data = /^data: (.*)$/m.exec(part);
				if (data) messages.push({ event: /^event: (.*)$/m.exec(part)?.[1] ?? 'message', data: JSON.parse(data[1]) });
			}
			wake();
		});
		res.on('error', () => {});
	});
	req.on('error', () => {});
	return {
		next: async (event, ok = () => true) => {
			const deadline = Date.now() + 5000;
			for (;;) {
				const at = messages.findIndex(m => m.event === event && ok(m.data));
				if (at >= 0) return messages.splice(at, 1)[0].data;
				const left = deadline - Date.now();
				if (left <= 0) throw new Error(`no "${event}" message came`);
				await new Promise(done => {
					const timer = setTimeout(done, left);
					wake = () => {
						clearTimeout(timer);
						done();
					};
				});
			}
		},
		close: () => req.destroy(),
	};
}
