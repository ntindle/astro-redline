// Redline without Astro: serves a folder of static pages, adds the browser half (page.js) to them, and keeps the marks
// (store.mjs). There can be a second door for people outside, where every request needs a key.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createShare } from './share.mjs';
import { isEvent, openStore } from './store.mjs';

const OURS = '/_redline/';
const SCRIPT = `${OURS}page.js`;
const TAG = `<script src="${SCRIPT}" defer></script>`;
const MAX_BODY = 100_000; // bytes; the longest change with every field full fits
const MAX_OPEN = 300; // pages listening at once
const KEEP = 'Max-Age=2592000; Path=/; SameSite=Lax; Secure';
const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.htm': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json',
	'.map': 'application/json',
	'.webmanifest': 'application/manifest+json',
	'.txt': 'text/plain; charset=utf-8',
	'.xml': 'application/xml',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.otf': 'font/otf',
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mp3': 'audio/mpeg',
	'.pdf': 'application/pdf',
	'.wasm': 'application/wasm',
};

const short = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const end = (res, code, body, type = 'text/plain; charset=utf-8') => {
	res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
	res.end(body);
};
const json = (res, code, value) => end(res, code, JSON.stringify(value), 'application/json');
const notFound = res => end(res, 404, 'Not found');

const same = (a, b) => {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
};
const cookie = (req, wanted) => {
	for (const part of (req.headers.cookie ?? '').split(';')) {
		const i = part.indexOf('=');
		if (i < 0 || part.slice(0, i).trim() !== wanted) continue;
		try {
			return decodeURIComponent(part.slice(i + 1).trim());
		} catch {}
	}
	return '';
};
// `//host/` in a Location header is another site, so a path never starts with more than one slash.
const samePlace = pathname => `/${pathname.replace(/^[/\\]+/, '')}`;

class TooBig extends Error {}
const bodyOf = req =>
	new Promise((done, fail) => {
		const chunks = [];
		let size = 0;
		req.on('data', c => {
			size += c.length;
			if (size <= MAX_BODY) chunks.push(c);
			else if (size > MAX_BODY * 10) req.destroy();
		});
		req.on('end', () => (size > MAX_BODY ? fail(new TooBig()) : done(Buffer.concat(chunks).toString('utf8'))));
		req.on('error', fail);
		req.on('close', () => fail(new Error('the request was cut off')));
	});

// The tag goes before the last </body>. Read as latin1 so that whatever encoding the page is in, its bytes stay as they are.
const withScript = html => {
	const page = html.toString('latin1');
	if (page.includes(SCRIPT)) return html; // the page brings it along itself
	const at = page.toLowerCase().lastIndexOf('</body>');
	return Buffer.from(at < 0 ? `${page}\n${TAG}\n` : `${page.slice(0, at)}${TAG}\n${page.slice(at)}`, 'latin1');
};

// Made once and kept beside the marks. It is never logged.
const keyIn = async file => {
	try {
		const key = (await readFile(file, 'utf8')).trim();
		if (key.length >= 24) return key;
	} catch (err) {
		if (err.code !== 'ENOENT') throw err;
	}
	const key = randomBytes(24).toString('base64url');
	await writeFile(file, `${key}\n`, { mode: 0o600 });
	return key;
};

const listen = (server, port, host) =>
	new Promise((done, fail) => {
		server.once('error', fail);
		server.listen(port, host, () => {
			server.off('error', fail);
			done();
		});
	});

/**
 * @param {{ root: string, file: string, hosts?: string[], port: number, inject?: boolean, name?: string, on?: boolean,
 *   outsidePort?: number, funnel?: number, log?: (line: string) => void, now?: () => Date,
 *   run?: Parameters<typeof createShare>[0]['run'], reachable?: Parameters<typeof createShare>[0]['reachable'] }} options
 */
export async function serve(options) {
	const { file, hosts = ['127.0.0.1'], port, inject = true, name = '', on = false, outsidePort, funnel, log = () => {}, now, run, reachable } = options;
	const root = await realpath(options.root);
	const store = await openStore({ file, log, now });
	const marksDir = await realpath(store.dir);
	const keyFile = path.join(store.dir, 'share-key');
	const key = outsidePort ? await keyIn(keyFile) : '';
	const share = outsidePort && funnel ? createShare({ funnel, port: outsidePort, key, log, run, reachable }) : null;
	const script = await readFile(new URL('./page.js', import.meta.url), 'utf8');

	// Every open page keeps one line open to here. It carries the marks as they change, and who else is here.
	const open = new Map();
	const push = (res, data) => {
		if (res.writableLength > 8_000_000) res.destroy(); // a page that stopped reading
		else res.write(data);
	};
	const unlisten = store.onChange(list => {
		const data = `data: ${JSON.stringify(list)}\n\n`;
		for (const res of open.keys()) push(res, data);
	});
	let peopleTimer;
	const tellPeople = () => {
		clearTimeout(peopleTimer);
		peopleTimer = setTimeout(() => {
			const people = new Map();
			for (const p of open.values()) if (p.name) people.set(`${p.outside} ${p.name}`, p);
			const data = `event: people\ndata: ${JSON.stringify([...people.values()])}\n\n`;
			for (const res of open.keys()) push(res, data);
		}, 200);
	};
	const heartbeat = setInterval(() => {
		for (const res of open.keys()) push(res, ': still here\n\n');
	}, 25_000);
	heartbeat.unref();

	const events = async (res, url, outside) => {
		if (open.size >= MAX_OPEN) return end(res, 503, 'Too many pages are open');
		const list = await store.list();
		if (res.destroyed) return;
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
		res.write(`retry: 2000\n\ndata: ${JSON.stringify(list)}\n\n`);
		open.set(res, { name: short(url.searchParams.get('as'), 40), page: short(url.searchParams.get('page'), 300) || '/', ...(outside ? { outside } : {}) });
		tellPeople();
		res.on('close', () => {
			open.delete(res);
			tellPeople();
		});
	};

	// A POST has to say it is JSON: another site's page can't send that here without asking first, and nothing here says
	// yes to that.
	const message = async (req, res) => {
		if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return void end(res, 415, 'Send JSON');
		try {
			const msg = JSON.parse(await bodyOf(req));
			if (msg && typeof msg === 'object') return msg;
		} catch (err) {
			if (err instanceof TooBig) return void end(res, 413, 'Too big');
		}
		end(res, 400, 'Not JSON');
	};

	const api = async (req, res, url, outside) => {
		const what = url.pathname.slice(OURS.length);
		const get = req.method === 'GET';
		if (what === 'page.js' && get) {
			// What the page has to know from here comes with the script, so it is there before anything runs.
			const config = { outside, on, name: outside ? '' : name, suggest: outside ? short(cookie(req, 'redline_name'), 40) : '' };
			return end(res, 200, `window.__redlineConfig = ${JSON.stringify(config)};\n${script}`, TYPES['.js']);
		}
		if (what === 'events' && get) return events(res, url, outside);
		if (what === 'marks' && get) return json(res, 200, await store.list());
		if (what === 'marks' && req.method === 'POST') {
			const msg = await message(req, res);
			if (!msg) return;
			if (!isEvent(msg.event)) return end(res, 400, 'Unknown event');
			// Which door a change came through is for the server to say, never for the page.
			const list = await store.change(msg.event, msg.payload, { outside });
			log(`${msg.event}: ${list.length} marks`);
			return json(res, 200, list);
		}
		if (what === 'share' && !outside) {
			if (get) return json(res, 200, share ? await share.state(short(url.searchParams.get('as'), 40)) : { available: false });
			if (req.method === 'POST') {
				const msg = await message(req, res);
				if (!msg) return;
				if (!share) return json(res, 409, { available: false });
				if (typeof msg.on !== 'boolean') return end(res, 400, 'Say on: true or on: false');
				return json(res, 200, await share.set(msg.on, short(msg.as, 40)));
			}
		}
		notFound(res);
	};

	// Where a path leads, once links and Windows' short names are followed: inside the folder, and never to a hidden
	// file (.env, .git, the marks in .redline) or to one of the store's own.
	const find = async wanted => {
		const real = await realpath(wanted).catch(() => null);
		if (!real) return null;
		const inside = path.relative(root, real);
		if (path.isAbsolute(inside) || inside.split(path.sep).some(part => part.startsWith('.'))) return null;
		const marks = path.relative(marksDir, real);
		if (!path.isAbsolute(marks) && store.owns(marks)) return null;
		const st = await stat(real);
		return { real, st };
	};

	const page = async (req, res, url) => {
		let rel;
		try {
			rel = decodeURIComponent(url.pathname);
		} catch {
			return notFound(res);
		}
		if (rel.includes('\0') || (process.platform === 'win32' && rel.includes(':'))) return notFound(res);
		const wanted = path.join(root, rel);
		if (wanted !== root && !wanted.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) return notFound(res);
		let hit = await find(wanted);
		if (hit?.st.isDirectory()) {
			if (!rel.endsWith('/')) {
				res.writeHead(301, { location: `${samePlace(url.pathname)}/${url.search}`, 'cache-control': 'no-store' });
				return res.end();
			}
			hit = await find(path.join(wanted, 'index.html'));
		} else if (!hit && !rel.endsWith('/')) hit = await find(`${wanted}.html`); // /about for about.html
		if (!hit?.st.isFile()) return notFound(res);

		const ext = path.extname(hit.real).toLowerCase();
		const html = inject && (ext === '.html' || ext === '.htm');
		const etag = `"${hit.st.size}-${Math.round(hit.st.mtimeMs)}${html ? '-r' : ''}"`;
		const headers = { 'content-type': TYPES[ext] ?? 'application/octet-stream', etag, 'cache-control': 'no-cache' };
		if (req.headers['if-none-match'] === etag) {
			res.writeHead(304, headers);
			return res.end();
		}
		if (html) {
			const body = withScript(await readFile(hit.real));
			res.writeHead(200, { ...headers, 'content-length': body.length });
			return res.end(req.method === 'HEAD' ? undefined : body);
		}
		res.writeHead(200, { ...headers, 'content-length': hit.st.size });
		if (req.method === 'HEAD') return res.end();
		await pipeline(createReadStream(hit.real), res).catch(() => res.destroy()); // the reader went away
	};

	// The outside door: the key comes in the link once, then moves into a cookie that scripts can't read, and the
	// address is clean again. Returns true when the request may go on; otherwise it has been answered.
	const mayEnter = (req, res, url) => {
		const given = url.searchParams.get('k');
		if (given == null) {
			if (same(cookie(req, 'redline_key'), key)) return true;
			notFound(res);
			return false;
		}
		if (!same(given, key)) {
			notFound(res);
			return false;
		}
		const as = short(url.searchParams.get('as'), 40);
		url.searchParams.delete('k');
		url.searchParams.delete('as');
		res.writeHead(302, {
			location: samePlace(url.pathname) + url.search,
			'set-cookie': [`redline_key=${key}; HttpOnly; ${KEEP}`, ...(as ? [`redline_name=${encodeURIComponent(as)}; HttpOnly; ${KEEP}`] : [])],
			'cache-control': 'no-store',
		});
		res.end();
		return false;
	};

	const handle = async (req, res, outside) => {
		let url;
		try {
			// `//a/b` is a path here, not a host.
			url = new URL(req.url.startsWith('/') ? `http://localhost${req.url}` : req.url, 'http://localhost');
		} catch {
			return notFound(res);
		}
		if (outside) {
			res.setHeader('x-robots-tag', 'noindex, nofollow');
			res.setHeader('referrer-policy', 'no-referrer');
			if (!mayEnter(req, res, url)) return;
		}
		if (url.pathname.startsWith(OURS)) return api(req, res, url, outside);
		if (req.method !== 'GET' && req.method !== 'HEAD') return end(res, 405, 'Only GET');
		return page(req, res, url);
	};
	const door = outside =>
		http.createServer((req, res) => {
			handle(req, res, outside).catch(err => {
				log(`a request failed: ${err.message}`);
				if (res.headersSent) res.destroy();
				else end(res, 500, 'Something went wrong');
			});
		});

	const servers = [];
	const close = async () => {
		clearInterval(heartbeat);
		clearTimeout(peopleTimer);
		unlisten();
		await Promise.all(
			servers.map(
				s =>
					new Promise(done => {
						s.close(done);
						s.closeAllConnections();
					}),
			),
		);
		clearTimeout(peopleTimer);
		await store.close();
	};
	try {
		for (const host of hosts) {
			const s = door(false);
			await listen(s, port, host);
			servers.push(s);
		}
		if (outsidePort) {
			// On this machine only: something else (a tunnel) has to bring people to it.
			const s = door(true);
			await listen(s, outsidePort, '127.0.0.1');
			servers.push(s);
		}
	} catch (err) {
		await close();
		throw err;
	}
	return { keyFile, close };
}
