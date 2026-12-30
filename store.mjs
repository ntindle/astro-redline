// The marks file, for the standalone server (see server.mjs). It is the same file index.mjs writes, with a few optional
// fields more. One change at a time, each made against the file as it is now, so edits from outside are never undone.
import { randomUUID } from 'node:crypto';
import { constants, watch } from 'node:fs';
import { appendFile, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const name = v => text(v, 200)?.replace(/\s+/g, ' ').trim().slice(0, 40) || null;
const status = v => (v === 'open' || v === 'done' ? v : null);
const fraction = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000 : null);

const THREAD_MAX = 200;

// What a browser may ask for. `clean` keeps the known fields and bounds each one, and what it returns is what goes in
// the journal. `apply` returns the new list, or nothing when there is nothing to change. A change can arrive twice
// (the answer to the first try got lost), so each one has to be safe to repeat.
const EVENTS = {
	add: {
		clean: a => {
			const x = fraction(a.x);
			const y = fraction(a.y);
			const spot = x != null && y != null;
			return {
				id: text(a.id, 64) || randomUUID(),
				page: text(a.page, 300) ?? '/',
				text: text(a.text, 2000) ?? '',
				cut: a.cut === true,
				replace: text(a.replace, 2000),
				note: text(a.note, 4000) ?? '',
				selector: text(a.selector, 1000),
				image: spot ? text(a.image, 300) : null,
				x: spot ? x : null,
				y: spot ? y : null,
				by: name(a.by),
			};
		},
		apply: (list, a, { at, outside }) => {
			if (list.some(x => x.id === a.id)) return;
			const mark = {
				id: a.id,
				n: list.reduce((max, x) => Math.max(max, x.n ?? 0), 0) + 1,
				page: a.page,
				status: 'open',
				text: a.text,
				cut: a.cut,
				replace: a.replace,
				note: a.note,
				reply: null,
				selector: a.selector,
			};
			if (a.x != null) Object.assign(mark, { ...(a.image ? { image: a.image } : {}), x: a.x, y: a.y });
			if (a.by) mark.by = a.by;
			if (outside) mark.outside = true;
			mark.created = at;
			return [...list, mark];
		},
	},

	// Someone who came through the outside door can only rewrite a mark that came through it too. Anyone can reopen one.
	update: {
		clean: ({ id, patch }) => {
			const p = patch && typeof patch === 'object' ? patch : {};
			return {
				id: text(id, 64),
				patch: {
					...('replace' in p ? { replace: text(p.replace, 2000) } : {}),
					...('note' in p ? { note: text(p.note, 4000) ?? '' } : {}),
					...(status(p.status) ? { status: p.status } : {}),
				},
			};
		},
		apply: (list, { id, patch }, { outside }) => {
			const a = list.find(x => x.id === id);
			if (!a) return;
			const may = !outside || a.outside === true;
			if (!may && patch.status !== 'open') return;
			Object.assign(a, may ? patch : { status: 'open' });
			return list;
		},
	},

	remove: {
		clean: ({ id }) => ({ id: text(id, 64) }),
		apply: (list, { id }, { outside }) => {
			const next = list.filter(x => x.id !== id || (outside && x.outside !== true));
			return next.length < list.length ? next : undefined;
		},
	},

	// The answer to a note, from whoever works through the marks.
	reply: {
		clean: a => ({ id: text(a.id, 64), reply: text(a.reply, 4000), by: name(a.by), status: status(a.status) }),
		apply: (list, r, { outside }) => {
			const a = list.find(x => x.id === r.id);
			if (!a || outside) return;
			a.reply = r.reply;
			if (r.by) a.replyBy = r.by;
			if (r.status) a.status = r.status;
			return list;
		},
	},

	// A line in the talk under a note. A person who writes there wants an answer, so the note is open again; an answer
	// says for itself whether the note is done.
	say: {
		clean: a => ({
			id: text(a.id, 64),
			lineId: text(a.lineId, 64) || randomUUID(),
			by: name(a.by),
			text: (text(a.text, 4000) ?? '').trim(),
			answer: a.answer === true,
			status: status(a.status),
		}),
		apply: (list, line, { at, outside }) => {
			const a = list.find(x => x.id === line.id);
			if (!a || !line.text) return;
			const thread = Array.isArray(a.thread) ? a.thread : [];
			if (thread.some(l => l.id === line.lineId)) return;
			const answer = line.answer && !outside;
			a.thread = [
				...thread,
				{ id: line.lineId, by: line.by ?? 'Someone', text: line.text, at, ...(answer ? { answer } : {}), ...(outside ? { outside } : {}) },
			].slice(-THREAD_MAX);
			a.status = (answer && line.status) || 'open';
			return list;
		},
	},

	// One pick per group for each person, so nobody's pick replaces anybody else's. The same name through the outside
	// door is a different person. `on: false` takes the pick back.
	pick: {
		clean: a => ({
			page: text(a.page, 300) ?? '/',
			group: text(a.group, 200),
			value: text(a.value, 200),
			label: text(a.label, 400),
			by: name(a.by),
			on: a.on !== false,
		}),
		apply: (list, p, { at, outside }) => {
			if (!p.group || !p.value) return;
			const mine = x => x.pick === true && x.group === p.group && (x.by ?? null) === p.by && (x.outside === true) === outside;
			const had = list.find(mine);
			if (p.on ? had?.value === p.value : had?.value !== p.value) return;
			const next = list.filter(x => !mine(x));
			if (p.on)
				next.push({
					id: randomUUID(),
					n: 0,
					page: p.page,
					status: 'open',
					pick: true,
					group: p.group,
					value: p.value,
					text: p.label ?? p.value,
					cut: false,
					replace: null,
					note: '',
					reply: null,
					selector: null,
					...(p.by ? { by: p.by } : {}),
					...(outside ? { outside: true } : {}),
					created: at,
				});
			return next;
		},
	},
};

export const isEvent = event => Object.hasOwn(EVENTS, event);

/**
 * @param {{ file: string, log?: (line: string) => void, now?: () => Date }} options
 */
export async function openStore({ file, log = () => {}, now = () => new Date() }) {
	const dir = path.dirname(file);
	const base = path.basename(file);
	const journal = path.join(dir, 'journal.jsonl');
	const backup = path.join(dir, 'backup');
	await mkdir(backup, { recursive: true });

	// The last list that parsed, so a half-written file never blanks the page.
	let last = [];
	const read = async () => {
		let raw;
		try {
			raw = await readFile(file, 'utf8');
		} catch (err) {
			if (err.code !== 'ENOENT') throw err;
			last = [];
			return { list: [], unreadable: false };
		}
		try {
			const list = JSON.parse(raw.replace(/^\uFEFF/, ''));
			if (Array.isArray(list) && list.every(x => x && typeof x === 'object')) {
				last = list;
				return { list, unreadable: false };
			}
		} catch {}
		return { list: last, unreadable: true };
	};

	const listeners = new Set();
	let told = '';
	const tell = list => {
		told = JSON.stringify(list);
		for (const fn of listeners) fn(list);
	};

	// On Windows a rename fails for a moment while something else (an editor, a virus scanner) has the file open.
	const write = async list => {
		await writeFile(`${file}.tmp`, `${JSON.stringify(list, null, '\t')}\n`);
		for (let tries = 1; ; tries++) {
			try {
				return await rename(`${file}.tmp`, file);
			} catch (err) {
				if (tries === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
				await sleep(40 * tries);
			}
		}
	};

	const keepAside = async at => {
		const aside = `${file}.unreadable-${at.replace(/[:.]/g, '-')}`;
		await copyFile(file, aside);
		log(`${base} did not parse, so it was kept as ${path.basename(aside)}`);
	};

	// The first copy of an hour stays: a later one could be the copy of a mistake.
	let copied = '';
	const hourlyCopy = async at => {
		const hour = at.slice(0, 13).replace('T', '-');
		if (hour === copied) return;
		copied = hour;
		const { name: stem, ext } = path.parse(base);
		await copyFile(file, path.join(backup, `${stem}-${hour}${ext}`), constants.COPYFILE_EXCL).catch(err => {
			if (err.code !== 'EEXIST') log(`the hourly copy failed: ${err.message}`);
		});
	};

	let queue = Promise.resolve();
	const inTurn = job => {
		const run = queue.then(job);
		queue = run.catch(() => {});
		return run;
	};

	const change = (event, payload, { outside = false } = {}) =>
		inTurn(async () => {
			let { list, unreadable } = await read();
			if (unreadable) {
				// It may be half-way through being written: look once more before calling it unreadable.
				await sleep(200);
				({ list, unreadable } = await read());
			}
			const at = now().toISOString();
			const { clean, apply } = EVENTS[event];
			const wanted = clean(payload && typeof payload === 'object' ? payload : {});
			const next = apply(structuredClone(list), wanted, { at, outside });
			if (!next) return list;
			if (unreadable) await keepAside(at);
			// The journal comes first: whatever goes wrong with the file after this, the change is written down.
			await appendFile(journal, `${JSON.stringify({ at, event, ...(outside ? { outside } : {}), payload: wanted })}\n`);
			await write(next);
			last = next;
			await hourlyCopy(at);
			tell(next);
			return next;
		});

	const first = await read();
	told = JSON.stringify(first.list);
	if (first.unreadable) log(`${base} does not parse. It is left alone until the next change, and then kept beside the new one.`);

	// Edits to the file from outside the browser (an agent marking marks done) show up on the page.
	let timer;
	const watcher = watch(dir, (_, changed) => {
		if (changed !== base) return;
		clearTimeout(timer);
		timer = setTimeout(() => {
			inTurn(async () => {
				const { list, unreadable } = await read();
				if (!unreadable && JSON.stringify(list) !== told) tell(list);
			}).catch(err => log(err.message));
		}, 150);
	});
	watcher.on('error', err => log(`edits to ${base} from outside are no longer seen: ${err.message}`));

	return {
		dir,
		// In turn with the changes, so a page that has just been given the list can't miss the change after it.
		list: () => inTurn(async () => (await read()).list),
		change,
		onChange: fn => {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		// Is this one of the store's own files? `file` is relative to the store's folder.
		owns: relative => {
			const f = relative.toLowerCase();
			const b = base.toLowerCase();
			return f === b || f.startsWith(`${b}.`) || f === 'journal.jsonl' || f === 'share-key' || f === 'backup' || f.startsWith(`backup${path.sep}`);
		},
		close: async () => {
			clearTimeout(timer);
			watcher.close();
			listeners.clear();
			await queue;
		},
	};
}
