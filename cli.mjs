#!/usr/bin/env node
// The astro-redline command: `serve` a folder of pages, `reply` to the notes on it, `share` it with people outside.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { reply } from './reply.mjs';
import { serve } from './server.mjs';
import { FUNNEL_PORTS } from './share.mjs';

const PORT = 4380;
const HELP = `astro-redline serve [folder]         Serve a folder of pages and mark them up.
  --port <port>                      The port to use. Default: ${PORT}.
  --host <address>                   Where to listen; more than one with commas. Default: 127.0.0.1.
  --file <file>                      Where marks are saved. Default: .redline/annotations.json.
  --name <name>                      Your name, so you aren't asked for it.
  --on                               Pages open with marking up switched on.
  --no-inject                        Don't add the script to the pages; they load /_redline/page.js themselves.
  --outside-port <port>              A second port for people outside, where every request needs a key.
  --funnel <${FUNNEL_PORTS.join('|')}>          Let "share" open that second port to the internet with Tailscale Funnel.

astro-redline reply <answers.json>   Answer notes: [{ "n": 12, "reply": "Done.", "status": "done" }]
  --as <name>                        Who the answer is from. Default: Agent.
  --dry                              Only say what would be sent.
  --url <url>                        The running server. Default: http://127.0.0.1:${PORT}.

astro-redline share [on|off]         Open or close the way in from outside (needs --funnel), or show it.
  --as <name>                        Put a name in the link.
  --url <url>                        The running server.`;

class Usage extends Error {}
const options = (args, wanted) => {
	try {
		return parseArgs({ args, options: { help: { type: 'boolean', short: 'h' }, ...wanted }, allowPositionals: true });
	} catch (err) {
		throw new Usage(err.message);
	}
};
const portOf = (flag, value) => {
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Usage(`--${flag} takes a port number`);
	return port;
};
const STRING = { type: 'string' };
const FLAG = { type: 'boolean' };
const URL_OPTION = { type: 'string', default: `http://127.0.0.1:${PORT}` };

const COMMANDS = {
	serve: async args => {
		const { values: v, positionals } = options(args, {
			port: { type: 'string', default: String(PORT) },
			host: { type: 'string', default: '127.0.0.1' },
			file: { type: 'string', default: '.redline/annotations.json' },
			name: STRING,
			on: FLAG,
			'no-inject': FLAG,
			'outside-port': STRING,
			funnel: STRING,
		});
		if (v.help) return console.log(HELP);
		if (positionals.length > 1) throw new Usage('serve takes one folder');
		const port = portOf('port', v.port);
		const outsidePort = v['outside-port'] && portOf('outside-port', v['outside-port']);
		const funnel = v.funnel && portOf('funnel', v.funnel);
		if (outsidePort === port) throw new Usage('--outside-port has to be another port than --port');
		if (funnel && !FUNNEL_PORTS.includes(funnel)) throw new Usage(`--funnel takes ${FUNNEL_PORTS.join(', ')}`);
		if (funnel && !outsidePort) throw new Usage('--funnel needs --outside-port');
		const hosts = v.host.split(',').map(h => h.trim()).filter(Boolean);
		if (!hosts.length) throw new Usage('--host takes an address');

		const folder = path.resolve(positionals[0] ?? '.');
		const file = path.resolve(v.file);
		const { keyFile } = await serve({
			root: folder,
			file,
			hosts,
			port,
			inject: !v['no-inject'],
			name: v.name,
			on: v.on,
			outsidePort,
			funnel,
			log: line => console.log(`${new Date().toTimeString().slice(0, 8)} ${line}`),
		});
		for (const host of hosts) console.log(`${folder} is at http://${host.includes(':') ? `[${host}]` : host}:${port}/`);
		console.log(`Marks are saved in ${file}`);
		if (hosts.some(h => !['127.0.0.1', '::1', 'localhost'].includes(h))) console.log('Anyone who can reach that address can read and write the marks.');
		if (outsidePort) console.log(`The outside door is at http://127.0.0.1:${outsidePort}/?k=<key>, with the key from ${keyFile}`);
	},

	reply: async args => {
		const { values: v, positionals } = options(args, { as: { type: 'string', default: 'Agent' }, dry: FLAG, url: URL_OPTION });
		if (v.help) return console.log(HELP);
		if (positionals.length !== 1) throw new Usage('reply takes one file with answers');
		const answers = JSON.parse((await readFile(positionals[0], 'utf8')).replace(/^\uFEFF/, ''));
		if (await reply({ url: v.url, as: v.as, answers, dry: v.dry })) process.exitCode = 1;
	},

	share: async args => {
		const { values: v, positionals } = options(args, { as: STRING, url: URL_OPTION });
		if (v.help) return console.log(HELP);
		const [want] = positionals;
		if (positionals.length > 1 || ![undefined, 'on', 'off'].includes(want)) throw new Usage('share takes on or off');
		const api = new URL('/_redline/share', v.url);
		const look = new URL(api);
		if (v.as) look.searchParams.set('as', v.as);
		const body = JSON.stringify({ on: want === 'on', as: v.as });
		let state = await (await fetch(...(want ? [api, { method: 'POST', headers: { 'content-type': 'application/json' }, body }] : [look]))).json();
		if (!state.available) throw new Error(state.error ?? state.why ?? 'the server was started without --outside-port and --funnel');
		if (state.error) throw new Error(state.error);
		if (want === 'on' && !state.ready) console.log('Switched on. It takes about a minute before the link works…');
		while (want === 'on' && state.on && !state.ready) {
			await sleep(3000);
			state = await (await fetch(look)).json();
		}
		if (!state.on) console.log('The way in from outside is closed.');
		else console.log(`${state.ready ? 'Open' : 'Open, but not answering yet'}: ${state.link}`);
	},
};

const [command, ...rest] = process.argv.slice(2);
try {
	if (!command || command === '--help' || command === '-h' || command === 'help') console.log(HELP);
	else if (!Object.hasOwn(COMMANDS, command)) throw new Usage(`there is no command "${command}"`);
	else await COMMANDS[command](rest);
} catch (err) {
	const why = err.code === 'EADDRINUSE' ? `port ${err.port} is already in use` : err.cause?.code === 'ECONNREFUSED' ? 'no server is running there' : err.message;
	console.error(`astro-redline: ${why}${err instanceof Usage ? '. See astro-redline --help.' : ''}`);
	process.exitCode = 1;
}
