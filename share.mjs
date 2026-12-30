// Switches a Tailscale Funnel on and off for the outside door (see server.mjs). Only used with --funnel. It touches one
// port only, and leaves that port alone when something else is already served there.
import { execFile } from 'node:child_process';
import { promises as dns } from 'node:dns';
import https from 'node:https';

export const FUNNEL_PORTS = [443, 8443, 10000]; // the ones a Funnel can use
const GIVE_UP_CHECKING = 180_000;

const runCommand = (cmd, args) =>
	new Promise(done => {
		execFile(cmd, args, { timeout: 25_000, windowsHide: true }, (err, stdout, stderr) =>
			done({ ok: !err, out: String(stdout ?? ''), err: String(stderr || err?.message || '').trim() }),
		);
	});

// Does the door answer from the internet yet? true, false, or null when that can't be found out. The name is looked up
// at its own name servers: a public resolver that is asked too early remembers the "no such name" for minutes.
const answersFromOutside = async (host, port) => {
	let addresses;
	try {
		const zone = await dns.resolveNs(host.split('.').slice(-2).join('.'));
		const servers = (await Promise.all(zone.slice(0, 3).map(n => dns.resolve4(n).catch(() => [])))).flat().slice(0, 3);
		if (!servers.length) return null;
		const resolver = new dns.Resolver({ timeout: 2500, tries: 1 });
		resolver.setServers(servers);
		addresses = await resolver.resolve4(host);
	} catch (err) {
		return err.code === 'ENOTFOUND' || err.code === 'ENODATA' ? false : null;
	}
	const ask = address =>
		new Promise(done => {
			const req = https.request(
				{ host: address, servername: host, port, path: '/', headers: { host: `${host}:${port}` }, timeout: 5000 },
				res => {
					res.resume();
					done(res.statusCode === 404); // what the door says to anyone without the key
				},
			);
			req.on('timeout', () => req.destroy(new Error('timeout')));
			req.on('error', () => done(false));
			req.end();
		});
	return addresses.length > 0 && (await Promise.all(addresses.map(ask))).every(Boolean);
};

/**
 * `run` and `reachable` can be replaced, so a test never runs a command or leaves the machine.
 * @param {{ funnel: number, port: number, key: string, log?: (line: string) => void,
 *   run?: (cmd: string, args: string[]) => Promise<{ ok: boolean, out: string, err: string }>,
 *   reachable?: (host: string, port: number) => Promise<boolean | null> }} options
 */
export function createShare({ funnel, port, key, log = () => {}, run = runCommand, reachable = answersFromOutside }) {
	const target = `http://127.0.0.1:${port}`;
	let host = '';
	let onSince = 0;
	let ready = false;

	const json = async args => {
		const { ok, out } = await run('tailscale', args);
		if (!ok) return null;
		try {
			return JSON.parse(out.trim() || '{}') ?? {};
		} catch {
			return null;
		}
	};

	// What is on our port now: 'ours', 'free' or 'taken'. Throws when Tailscale doesn't say.
	const look = async () => {
		host ||= String((await json(['status', '--json']))?.Self?.DNSName ?? '').replace(/\.$/, '');
		const config = host && (await json(['serve', 'status', '--json']));
		if (!config) throw new Error('Tailscale did not answer on this machine.');
		const at = `${host}:${funnel}`;
		const handlers = config.Web?.[at]?.Handlers ?? {};
		const paths = Object.keys(handlers);
		const ours = paths.length === 1 && handlers['/']?.Proxy === target;
		const taken = !ours && (paths.length > 0 || config.TCP?.[funnel] != null);
		return { use: ours ? 'ours' : taken ? 'taken' : 'free', on: ours && config.AllowFunnel?.[at] === true };
	};

	const state = async as => {
		let now;
		try {
			now = await look();
		} catch (err) {
			return { available: false, why: err.message };
		}
		if (!now.on) {
			onSince = 0;
			ready = false;
		} else {
			onSince ||= Date.now();
			// A Funnel takes about a minute to answer after it is switched on. The link isn't ready before that; if it
			// can't be checked from here, it counts as ready after three minutes.
			if (!ready) ready = (await reachable(host, funnel)) === true || Date.now() - onSince > GIVE_UP_CHECKING;
		}
		const link = `https://${host}${funnel === 443 ? '' : `:${funnel}`}/?k=${key}${as ? `&as=${encodeURIComponent(as)}` : ''}`;
		return { available: true, on: now.on, ready: now.on && ready, link };
	};

	return {
		state,
		set: async (on, as) => {
			let error;
			try {
				const { use } = await look();
				if (use === 'taken') error = `Port ${funnel} already serves something else through Tailscale, so it was left alone.`;
				else if (on || use === 'ours') {
					const r = await run('tailscale', on ? ['funnel', '--bg', `--https=${funnel}`, target] : ['funnel', `--https=${funnel}`, 'off']);
					if (r.ok) log(`the outside door was ${on ? 'opened to' : 'closed off from'} the internet`);
					else error = r.err.slice(0, 400) || 'Tailscale refused.';
				}
			} catch (err) {
				error = err.message;
			}
			onSince = 0;
			ready = false;
			return { ...(await state(as)), ...(error ? { error } : {}) };
		},
	};
}
