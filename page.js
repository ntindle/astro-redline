// The browser half of the standalone server (see server.mjs): what app.js does in Astro's toolbar, on a plain page and
// for more than one person. With marking up on, click anything to leave a note on it, cut it, or rewrite its text; a
// click on a picture pins the note to that spot. Numbered pins mark what's open, and green ones are done.
(() => {
	'use strict';
	// A framed page of the same site is marked up from the page around it, so there is only one set of controls.
	try {
		if (window.parent !== window && window.parent.location.origin === location.origin) return;
	} catch {}
	if (window.__redline) return;
	window.__redline = true;

	const CONFIG = window.__redlineConfig ?? {};
	const API = '/_redline';
	const ID = 'astro-redline';
	const ON = `${ID}:on`;
	const NAME = `${ID}:name`;
	const UNSENT = `${ID}:unsent:`;
	const RED = '#f43f5e';
	// The server cuts everything at these lengths. The page keeps to them too, so nothing is lost without a word.
	const MAX = { text: 2000, note: 4000, selector: 1000, page: 300, image: 300, name: 40, group: 200, label: 400 };

	const norm = s => (s ?? '').replace(/\s+/g, ' ').trim();
	const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
	const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const isImage = el => el instanceof HTMLImageElement;
	const textOf = el => norm(isImage(el) ? el.alt : el.innerText).slice(0, MAX.text);
	const isSpot = a => typeof a.x === 'number' && typeof a.y === 'number';
	const page = () => location.pathname.replace(/\/index\.html$/, '/').slice(0, MAX.page);

	// Browser storage can be switched off or full; everything still works then, until the page is closed.
	const stored = {
		get: (box, key) => {
			try {
				return window[box].getItem(key);
			} catch {
				return null;
			}
		},
		set: (box, key, value) => {
			try {
				window[box].setItem(key, value);
				return true;
			} catch {
				return false;
			}
		},
	};

	// ---- who is marking up ----
	const OUTSIDE = CONFIG.outside === true;
	let me = stored.get('localStorage', NAME) || CONFIG.name || '';
	// Someone with the same name who came through the other door is someone else. A mark without a name is from before
	// names were kept, or from Astro's toolbar: it belongs to whoever is on the first port.
	const own = a => (a.outside === true) === OUTSIDE && (!a.by || a.by === me);
	const nameOf = a => `${a.by || 'Reviewer'}${a.outside === true && !OUTSIDE ? ' (outside)' : ''}`;
	const when = iso => {
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
	};

	const STYLES = `
		:host { all: initial; }
		.box { position: fixed; display: none; pointer-events: none; box-sizing: border-box; z-index: 2147483000;
			border: 2px solid ${RED}; border-radius: 4px; background: rgba(244, 63, 94, 0.08); }
		.pins { position: fixed; inset: 0; pointer-events: none; z-index: 2147483001; }
		.pin { position: fixed; pointer-events: auto; width: 22px; height: 22px; padding: 0; box-sizing: border-box;
			border: 2px solid #fff; border-radius: 50%; background: ${RED}; color: #fff; cursor: pointer;
			font: 700 11px/18px ui-sans-serif, system-ui, sans-serif; text-align: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); }
		.pin.theirs { border-color: #c4b5fd; }
		.pin.done { background: #16a34a; }
		.pin.spot { border-radius: 50% 50% 50% 2px; }
		.pin.unsent { opacity: 0.6; }
		.pin.new { background: transparent; border: 2px dashed ${RED}; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9); pointer-events: none; }
		.pop, .panel { position: fixed; z-index: 2147483002; box-sizing: border-box; color: #e4e4e7; background: #13151a;
			border: 1px solid #343841; border-radius: 10px; font: 13px/1.4 ui-sans-serif, system-ui, sans-serif;
			box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45); }
		[hidden] { display: none !important; }
		.pop { width: 340px; max-width: calc(100vw - 16px); padding: 10px; }
		textarea { display: block; width: 100%; box-sizing: border-box; margin: 0 0 8px; padding: 6px 8px; color: inherit;
			background: #1f2229; border: 1px solid #343841; border-radius: 6px; font: inherit; resize: vertical;
			field-sizing: content; min-height: 2.6em; max-height: 40vh; }
		textarea:focus { outline: 2px solid #a78bfa; outline-offset: -1px; }
		.who { margin: 0 0 6px; color: #a1a1aa; font-size: 12px; }
		.who b { color: #e4e4e7; }
		.quote { margin: 0 0 8px; color: #a1a1aa; overflow-wrap: anywhere; }
		.cut { text-decoration: line-through; }
		.words { margin: 0 0 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
		.talk { margin: 0 0 8px; max-height: 34vh; overflow: auto; }
		.line { margin: 0 0 6px; padding-left: 8px; border-left: 2px solid #52525b; color: #d4d4d8; white-space: pre-wrap; overflow-wrap: anywhere; }
		.line.mine { border-left-color: ${RED}; }
		.line.answer { border-left-color: #a78bfa; }
		.line b { display: block; color: #a1a1aa; font-size: 11.5px; }
		.unsaved { margin: 8px 0 0; padding: 6px 8px; border-radius: 6px; background: #3b1d24; color: #fecdd3; }
		.actions { display: flex; gap: 6px; align-items: center; }
		.spacer { flex: 1; }
		.actions button { padding: 4px 10px; border: 1px solid #343841; border-radius: 6px; background: transparent;
			color: inherit; font: inherit; cursor: pointer; }
		.actions button:hover { background: #262a33; }
		.actions .primary, .actions .primary:hover { background: ${RED}; border-color: ${RED}; color: #fff; }
		.panel, .dock { right: var(--redline-right, 12px); left: var(--redline-left, auto); }
		.panel { bottom: calc(var(--redline-bottom, 12px) + 46px); width: 300px; max-width: calc(100vw - 24px); max-height: 56vh; overflow: auto; padding: 6px; }
		.head { display: flex; justify-content: space-between; padding: 4px 6px 6px; font-weight: 600; }
		.count, .from { color: #a1a1aa; font-weight: 400; }
		.item { display: flex; gap: 8px; align-items: center; width: 100%; padding: 5px 6px; box-sizing: border-box; border: 0; border-radius: 6px;
			background: transparent; color: inherit; font: inherit; text-align: left; }
		button.item { cursor: pointer; }
		button.item:hover { background: #1f2229; }
		.n { flex: none; width: 18px; height: 18px; border-radius: 50%; background: ${RED}; color: #fff;
			font: 700 10.5px/18px ui-sans-serif, system-ui, sans-serif; text-align: center; }
		.n.star { background: #7c3aed; }
		.done .n { background: #16a34a; }
		.what { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.done .what { color: #71717a; }
		.other { display: block; padding: 5px 6px; color: #a1a1aa; text-decoration: none; overflow-wrap: anywhere; }
		a.other:hover { color: #e4e4e7; }
		.you { display: flex; gap: 6px; margin-top: 4px; padding: 7px 6px 3px; border-top: 1px solid #343841; color: #a1a1aa; }
		.you button { padding: 0; border: 0; background: none; color: #c4b5fd; font: inherit; cursor: pointer; }
		.dock { position: fixed; bottom: var(--redline-bottom, 12px); z-index: 2147483002; display: flex; gap: 6px;
			font: 13px/1 ui-sans-serif, system-ui, sans-serif; }
		.dock button { display: inline-flex; gap: 7px; align-items: center; height: 36px; padding: 0 12px; border: 1px solid #343841; border-radius: 18px;
			background: #13151a; color: #e4e4e7; font: inherit; cursor: pointer; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3); }
		.dock button:hover { background: #1f2229; }
		.dot { width: 9px; height: 9px; border-radius: 50%; background: #52525b; }
		.on .dot { background: ${RED}; box-shadow: 0 0 0 3px rgba(244, 63, 94, 0.25); }
		.here .dot { background: #22c55e; }
		.badge { min-width: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; background: ${RED}; color: #fff;
			font: 700 11px/18px ui-sans-serif, system-ui, sans-serif; text-align: center; }
		.badge.none { background: #3f3f46; }
		.warn { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 2147483003; padding: 8px 14px; border-radius: 8px;
			background: #7f1d1d; color: #fff; font: 600 13px/1.3 ui-sans-serif, system-ui, sans-serif; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35); }
		.veil { position: fixed; inset: 0; z-index: 2147483004; display: grid; place-items: center; padding: 16px; box-sizing: border-box;
			background: rgba(15, 17, 21, 0.55); font: 14px/1.45 ui-sans-serif, system-ui, sans-serif; }
		.ask { width: 340px; max-width: 100%; box-sizing: border-box; padding: 18px; border: 1px solid #343841; border-radius: 12px;
			color: #e4e4e7; background: #13151a; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45); }
		.ask label { display: block; font-size: 17px; font-weight: 650; }
		.ask p { margin: 4px 0 12px; color: #a1a1aa; }
		.ask input { display: block; width: 100%; box-sizing: border-box; margin: 0 0 12px; padding: 9px 10px; border: 1px solid #343841;
			border-radius: 6px; background: #1f2229; color: inherit; font: inherit; font-size: 16px; }
		.ask input:focus { outline: 2px solid #a78bfa; outline-offset: -1px; }
	`;

	// ---- the parts on the page ----
	const make = (tag, cls, content) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (content != null) node.textContent = content;
		if (tag === 'button') node.type = 'button';
		return node;
	};
	const host = make('redline-ui');
	const canvas = host.attachShadow({ mode: 'open' });
	const box = make('div', 'box');
	const pins = make('div', 'pins');
	const pop = make('div', 'pop');
	const panel = make('div', 'panel');
	const dock = make('div', 'dock');
	const warn = make('div', 'warn');
	const hereBtn = make('button', 'here');
	const notesBtn = make('button', 'notes');
	const toggle = make('button', 'toggle');
	for (const part of [pop, panel, warn, hereBtn]) part.hidden = true;
	dock.append(hereBtn, notesBtn, toggle);
	canvas.append(make('style', null, STYLES), box, pins, pop, panel, dock, warn);

	let active = false;
	let saved = []; // what the server has
	let list = []; // that, plus what is still on its way there
	let people = [];
	let located = new Map();
	let hovered = null;
	let target = null; // the element the open note is on
	let spot = null; // and where on it, when it is a picture: { x, y } from 0 to 1
	let open = null; // the open note: { ann, dirty(), save(), warned }
	let panelOpen = false;

	const here = () => list.filter(a => a.page === page() && !a.pick).sort((a, b) => a.n - b.n);
	const inUi = e => e.composedPath().includes(host);
	// The page's own controls, and its pick buttons, work as usual and take no marks.
	const SKIP = '[data-redline-skip], [data-redline-pick]';
	const markable = el => el instanceof Element && el !== document.documentElement && el !== document.body && el !== host && !el.closest(SKIP);

	// Plain text, or text with inline bits like links, is something you can rewrite in place.
	const INLINE = new Set(['A', 'ABBR', 'B', 'BR', 'CODE', 'EM', 'I', 'MARK', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'WBR']);
	const rewritable = el => {
		if (isImage(el)) return false;
		const t = textOf(el);
		return t.length > 0 && t.length <= 800 && [...el.children].every(c => INLINE.has(c.tagName) && getComputedStyle(c).display.startsWith('inline'));
	};

	const cssPath = el => {
		const parts = [];
		for (let node = el; node && node !== document.body; node = node.parentElement) {
			if (node.id) {
				parts.unshift(`#${CSS.escape(node.id)}`);
				return parts.join(' > ');
			}
			let i = 1;
			for (let s = node.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === node.tagName) i++;
			parts.unshift(`${node.localName}:nth-of-type(${i})`);
		}
		return ['body', ...parts].join(' > ');
	};

	// Which picture it is: the page's own id for it, so a pin can follow a picture that moves, or else its address.
	const imageKey = el => {
		const key = el.dataset.redlineImage || el.getAttribute('src') || '';
		return key.length <= MAX.image && !key.startsWith('data:') ? key : '';
	};

	// ---- finding marks on the page ----
	let byText; // the last element that says a text, made at most once per look
	const saying = want => {
		if (!byText) {
			byText = new Map();
			for (const el of document.body.querySelectorAll('*')) {
				if (el.localName === 'script' || el.localName === 'style' || el.localName === 'template' || isImage(el)) continue;
				const t = textOf(el);
				if (t) byText.set(t, el);
			}
		}
		return want.map(t => byText.get(t)).find(Boolean);
	};
	// A mark's elements: the picture it is on (every copy, when the page gave it an id), or where its text was, or
	// wherever its text (old or new) is now.
	const resolve = a => {
		let el = null;
		try {
			el = a.selector ? document.querySelector(a.selector) : null;
		} catch {}
		if (isSpot(a)) {
			if (el && isImage(el) && !el.dataset.redlineImage && imageKey(el) === (a.image ?? '')) return [el];
			const copies = a.image ? [...document.images].filter(i => imageKey(i) === a.image) : [];
			if (copies.length) return copies;
			return el && isImage(el) && !el.dataset.redlineImage && textOf(el) === a.text ? [el] : [];
		}
		const want = [a.text, a.replace].map(t => norm(t).slice(0, MAX.text)).filter(Boolean);
		const says = el ? norm(el.innerText).slice(0, MAX.text) : ''; // not textOf: a mark on a whole picture has no text
		if (el && (want.length ? want.includes(says) : !says)) return [el];
		const found = want.length ? saying(want) : null;
		return found ? [found] : [];
	};
	const locate = () => {
		byText = null;
		located = new Map(here().map(a => [a.id, resolve(a)]));
		byText = null;
	};

	// Can you see this element at that point? One that is scrolled out of its box or folded away can't be seen, and
	// neither can a picture that lies under another one.
	const showsAt = (el, x, y) => {
		if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
		for (const hit of document.elementsFromPoint(x, y)) {
			if (hit === host) continue;
			if (hit === el || el.contains(hit)) return true;
			if (isImage(el) && isImage(hit)) return false;
		}
		return false;
	};
	const shows = el =>
		[...el.getClientRects()].slice(0, 8).some(r => {
			const left = Math.max(r.left, 0);
			const top = Math.max(r.top, 0);
			const right = Math.min(r.right, innerWidth);
			const bottom = Math.min(r.bottom, innerHeight);
			if (right <= left || bottom <= top) return false;
			const inX = Math.min(6, (right - left) / 2);
			const inY = Math.min(6, (bottom - top) / 2);
			return showsAt(el, (left + right) / 2, (top + bottom) / 2) || showsAt(el, right - inX, top + inY) || showsAt(el, left + inX, top + inY);
		});
	const pointOf = (el, s) => {
		const r = el.getBoundingClientRect();
		return { x: r.left + s.x * r.width, y: r.top + s.y * r.height };
	};

	// ---- drawing ----
	const placeBox = () => {
		const el = !pop.hidden && target ? target : hovered;
		if (!active || !el?.isConnected || isImage(el)) {
			box.style.display = 'none';
			return;
		}
		const r = el.getBoundingClientRect();
		Object.assign(box.style, { display: 'block', top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
	};

	const placeSpot = (pin, at) => {
		pin.style.top = `${at.y - 20}px`;
		pin.style.left = `${at.x - 2}px`;
	};
	const placePins = () => {
		pins.replaceChildren();
		if (!active) return;
		const beside = new Map(); // how many pins an element has already: the next one goes beside them, not on top
		for (const a of here()) {
			for (const el of located.get(a.id) ?? []) {
				if (!el.isConnected) continue;
				const pin = make('button', `pin${a.status === 'done' ? ' done' : ''}${isSpot(a) ? ' spot' : ''}${a.unsent ? ' unsent' : ''}${own(a) ? '' : ' theirs'}`, String(a.n));
				if (isSpot(a)) {
					const at = pointOf(el, a);
					if (!showsAt(el, at.x, at.y)) continue;
					placeSpot(pin, at);
				} else {
					if (!shows(el)) continue;
					const r = el.getBoundingClientRect();
					const k = beside.get(el) ?? 0;
					beside.set(el, k + 1);
					pin.style.top = `${Math.max(4, r.top - 9)}px`;
					pin.style.left = `${Math.min(innerWidth - 26, Math.max(4, r.right - 11 - k * 24))}px`;
				}
				pin.title = `${own(a) ? '' : `${nameOf(a)}: `}${a.note || a.replace || a.text}`;
				pin.addEventListener('click', () => {
					keepOpenNote();
					openPop(el, a);
				});
				pins.append(pin);
			}
		}
		// the spot a new note is being written for
		if (!pop.hidden && spot && target?.isConnected && !open?.ann) {
			const pin = make('div', 'pin spot new');
			placeSpot(pin, pointOf(target, spot));
			pins.append(pin);
		}
	};

	const renderPanel = () => {
		const mine = here();
		const others = people.filter(p => !isMe(p));
		const everywhere = list.filter(a => !a.pick && a.status !== 'done').length;
		toggle.className = `toggle${active ? ' on' : ''}`;
		toggle.replaceChildren(make('span', 'dot'), make('span', null, 'Mark up'));
		toggle.setAttribute('aria-pressed', String(active));
		toggle.title = active ? 'On: click anything on the page to leave a note' : 'Off: the page works as usual';
		notesBtn.replaceChildren(make('span', null, 'Notes'), make('span', `badge${everywhere ? '' : ' none'}`, String(everywhere)));
		notesBtn.setAttribute('aria-expanded', String(panelOpen));
		hereBtn.hidden = !others.length;
		hereBtn.replaceChildren(make('span', 'dot'), make('span', null, others.length === 1 ? nameOf({ ...others[0], by: others[0].name }) : `${others.length} others`));
		hereBtn.title = 'Who else has this site open';
		panel.replaceChildren();
		panel.hidden = !panelOpen;
		if (!panelOpen) return;

		const head = (title, count) => {
			const node = make('div', 'head', title);
			if (count != null) node.append(make('span', 'count', String(count)));
			panel.append(node);
		};
		head('On this page', mine.filter(a => a.status !== 'done').length);
		for (const a of list.filter(x => x.pick && x.page === page())) {
			const row = make('div', 'item');
			row.append(make('span', 'n star', '★'), make('span', 'what', `${own(a) ? 'You' : nameOf(a)} picked ${a.text}`));
			panel.append(row);
		}
		if (!mine.length) panel.append(make('div', 'other', active ? 'Click anything on the page to leave a note.' : 'Turn on Mark up, then click anything on the page.'));
		for (const a of mine) {
			const row = make('button', `item${a.status === 'done' ? ' done' : ''}`);
			const what = make('span', `what${a.cut ? ' cut' : ''}`, a.note || (a.replace != null ? `→ ${a.replace}` : a.text || a.selector));
			if (!own(a)) what.prepend(make('span', 'from', `${nameOf(a)}: `));
			row.append(make('span', 'n', String(a.n)), what);
			row.addEventListener('click', () => goTo(a));
			panel.append(row);
		}
		const link = (path, words) => {
			const node = make('a', 'other', words);
			node.href = path;
			// The path comes from the marks file or another reader: only ever a page of this site.
			if (node.origin === location.origin) panel.append(node);
		};
		const elsewhere = new Map();
		for (const a of list) if (a.page !== page() && !a.pick && a.status !== 'done') elsewhere.set(a.page, (elsewhere.get(a.page) ?? 0) + 1);
		for (const [p, n] of elsewhere) link(p, `${p} · ${n}`);
		if (others.length) head('Here now');
		for (const p of others) link(p.page, `${nameOf({ ...p, by: p.name })} · ${p.page === page() ? 'this page' : p.page}`);
		const you = make('div', 'you', `You are ${me || 'not named yet'}.`);
		const change = make('button', null, 'Change');
		change.addEventListener('click', askName);
		you.append(change);
		panel.append(you);
	};

	// A pick button is pressed when it is this person's pick. The page can show the others' from the attribute.
	const valueOf = b => (b.dataset.redlineValue || textOf(b)).slice(0, MAX.group);
	const renderPicks = () => {
		for (const b of document.querySelectorAll('[data-redline-pick]')) {
			const picks = list.filter(a => a.pick && a.group === b.dataset.redlinePick && a.value === valueOf(b));
			const others = picks.filter(a => !own(a)).map(nameOf);
			const on = picks.some(own);
			b.setAttribute('aria-pressed', String(on));
			b.toggleAttribute('data-redline-picked', on);
			if (others.length) b.setAttribute('data-redline-picked-by', others.join(', '));
			else b.removeAttribute('data-redline-picked-by');
		}
	};

	const render = () => {
		placeBox();
		placePins();
		renderPanel();
		renderPicks();
	};

	// ---- the server ----
	// Every change is kept in the browser, each under a key of its own so that two tabs don't overwrite each other's,
	// until the server says it has it.
	let unsent = [];
	const recall = () => {
		try {
			for (const key of Object.keys(localStorage)) {
				if (!key.startsWith(UNSENT)) continue;
				try {
					unsent.push({ key, kept: true, ...JSON.parse(localStorage.getItem(key)) });
				} catch {}
			}
		} catch {}
		unsent.sort((a, b) => a.at - b.at);
	};
	const forget = change => {
		unsent = unsent.filter(c => c !== change);
		try {
			localStorage.removeItem(change.key);
		} catch {}
	};
	const sentElsewhere = change => {
		try {
			return change.kept && localStorage.getItem(change.key) === null; // another tab got it across
		} catch {
			return false;
		}
	};

	// The list as it will be once a change has arrived, so the page doesn't wait for the server.
	const withChange = (l, { event, payload: p }) => {
		const mine = OUTSIDE ? { outside: true } : {};
		if (event === 'add') return l.some(x => x.id === p.id) ? l : [...l, { n: l.reduce((max, x) => Math.max(max, x.n ?? 0), 0) + 1, status: 'open', reply: null, ...p, ...mine, unsent: true }];
		if (event === 'update') return l.map(x => (x.id === p.id ? { ...x, ...p.patch } : x));
		if (event === 'remove') return l.filter(x => x.id !== p.id);
		if (event === 'say')
			return l.map(x =>
				x.id !== p.id || x.thread?.some(t => t.id === p.lineId) ? x : { ...x, status: 'open', thread: [...(x.thread ?? []), { id: p.lineId, by: p.by, text: p.text, ...mine }] },
			);
		if (event === 'pick') {
			const next = l.filter(x => !(x.pick && x.group === p.group && own(x)));
			return p.on ? [...next, { id: `pick:${p.group}`, n: 0, page: p.page, status: 'open', pick: true, group: p.group, value: p.value, text: p.label, by: p.by, ...mine }] : next;
		}
		return l;
	};

	const refresh = () => {
		list = unsent.reduce(withChange, saved);
		locate();
		render();
		// The open note is on show too: bring it up to date, unless something is being written in it.
		if (open?.ann && !open.dirty()) {
			const now = list.find(a => a.id === open.ann.id);
			if (now && JSON.stringify(now) !== JSON.stringify(open.ann)) openPop(target, now);
		}
		window.dispatchEvent(new CustomEvent('redline:list', { detail: structuredClone(list) }));
	};

	const warnOf = words => {
		warn.textContent = words;
		warn.hidden = !words;
	};
	let sending = false;
	const flush = async () => {
		if (sending || !unsent.length) return;
		sending = true;
		let trouble = '';
		try {
			while (unsent.length) {
				const change = unsent[0];
				if (!sentElsewhere(change)) {
					const res = await fetch(`${API}/marks`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ event: change.event, payload: change.payload }),
						keepalive: true, // it still arrives when the page is being left
						signal: AbortSignal.timeout(15000),
					});
					// These won't be any different the next time, and must not hold up what comes after.
					if (res.status === 400 || res.status === 413) {
						console.error('Redline: the server would not take this change', change);
						trouble = 'One change could not be saved. It is in the browser console.';
					} else if (!res.ok) throw new Error(String(res.status));
					else saved = await res.json();
				}
				forget(change);
			}
		} catch {
			trouble = `${unsent.length === 1 ? '1 change is' : `${unsent.length} changes are`} not saved yet. Trying again…`;
		}
		sending = false;
		warnOf(trouble);
		refresh();
	};
	const send = (event, payload) => {
		const at = Math.max(Date.now(), (unsent.at(-1)?.at ?? 0) + 1);
		const change = { key: `${UNSENT}${at}-${newId()}`, at, event, payload };
		change.kept = stored.set('localStorage', change.key, JSON.stringify({ at, event, payload }));
		unsent.push(change);
		refresh();
		flush();
	};

	// One line stays open to the server: it brings the marks as anyone changes them, and who else is here.
	let line = null;
	const hangUp = () => {
		line?.close();
		line = null;
	};
	const listen = () => {
		hangUp();
		line = new EventSource(`${API}/events?as=${encodeURIComponent(me)}&page=${encodeURIComponent(page())}`);
		line.onmessage = e => {
			saved = JSON.parse(e.data);
			refresh();
			openFromHash();
		};
		// The browser tries again by itself when the line drops, but not when the server turned it away.
		line.onerror = () => {
			const lost = line;
			if (lost?.readyState === EventSource.CLOSED) setTimeout(() => line === lost && listen(), 10000);
		};
		line.addEventListener('people', e => {
			people = JSON.parse(e.data);
			renderPanel();
			window.dispatchEvent(new CustomEvent('redline:people', { detail: structuredClone(people) }));
		});
	};
	const isMe = p => p.name === me && (p.outside === true) === OUTSIDE;

	// ---- the open note ----
	const placePop = () => {
		if (pop.hidden) return;
		let r = { top: innerHeight / 3, bottom: innerHeight / 3, left: (innerWidth - 340) / 2 };
		if (target?.isConnected) {
			r = target.getBoundingClientRect();
			if (spot) {
				const at = pointOf(target, spot);
				r = { top: at.y - 22, bottom: at.y + 6, left: at.x + 14 };
			}
		}
		const h = pop.offsetHeight;
		const w = pop.offsetWidth;
		let top = r.bottom + 8;
		if (top + h > innerHeight - 8) top = r.top - h - 8;
		if (top < 8) top = Math.max(8, innerHeight - h - 80);
		pop.style.top = `${top}px`;
		pop.style.left = `${Math.min(Math.max(8, r.left), innerWidth - w - 8)}px`;
	};

	const closePop = () => {
		pop.hidden = true;
		target = null;
		spot = null;
		open = null;
		placeBox();
		placePins();
	};
	// Clicking somewhere else never throws away a note with words in it: it is saved, and can be deleted.
	const keepOpenNote = () => {
		if (open?.dirty()) open.save();
	};

	const add = (el, at, fields) => {
		const selector = cssPath(el);
		send('add', {
			id: newId(),
			page: page(),
			selector: selector.length <= MAX.selector ? selector : null,
			text: textOf(el),
			cut: false,
			replace: null,
			note: '',
			by: me,
			...(at ? { image: imageKey(el) || null, ...at } : {}),
			...fields,
		});
	};

	function openPop(el, ann, at) {
		target = el;
		spot = ann ? (isSpot(ann) ? { x: ann.x, y: ann.y } : null) : (at ?? null);
		pop.replaceChildren();
		const original = ann ? ann.text : textOf(el);
		// Someone else's note can be read and answered, but not rewritten or deleted.
		const mine = !ann || own(ann);
		if (ann) {
			const head = make('div', 'who');
			head.append(make('b', null, mine ? 'You' : nameOf(ann)), document.createTextNode(ann.created ? ` · ${when(ann.created)}` : ''));
			pop.append(head);
		}
		const canRewrite = mine && !spot && !ann?.cut && (ann?.replace != null || (el?.isConnected && rewritable(el)));
		const field = canRewrite ? make('textarea', 'text') : null;
		if (field) {
			field.maxLength = MAX.text;
			field.value = ann?.replace ?? original;
			field.setAttribute('aria-label', 'Text');
			pop.append(field);
		} else {
			const words = ann && !mine && ann.replace != null ? `${original} → ${ann.replace}` : original;
			pop.append(make('div', `quote${ann?.cut ? ' cut' : ''}`, clip(words || (spot ? 'A picture' : (el?.localName ?? '')), 240)));
		}
		const note = make('textarea', 'note');
		note.maxLength = MAX.note;
		note.placeholder = spot ? 'Note on this spot' : 'Note';
		note.value = ann?.note ?? '';
		if (mine) pop.append(note);
		else if (ann.note) pop.append(make('div', 'words', ann.note));

		// The talk under a note: the reply first, then what anyone has added. Your own note with nothing under it yet has
		// no box for this: you just change the note.
		const lines = ann ? [...(ann.reply ? [{ by: ann.replyBy || 'Reply', text: ann.reply, answer: true }] : []), ...(ann.thread ?? [])] : [];
		if (lines.length) {
			const talk = make('div', 'talk');
			for (const l of lines) {
				const byMe = !l.answer && l.by === me && (l.outside === true) === OUTSIDE;
				const row = make('div', `line${l.answer ? ' answer' : byMe ? ' mine' : ''}`);
				row.append(make('b', null, byMe ? 'You' : nameOf(l)), document.createTextNode(l.text));
				talk.append(row);
			}
			pop.append(talk);
			requestAnimationFrame(() => {
				talk.scrollTop = talk.scrollHeight;
			});
		}
		const say = ann && (!mine || lines.length) ? make('textarea', 'say') : null;
		if (say) {
			say.maxLength = MAX.note;
			say.placeholder = 'Reply';
			pop.append(say);
		}

		const typed = () => ({
			replace: field && norm(field.value) !== norm(original) ? field.value.trim() : null,
			note: note.value.trim(),
			line: say?.value.trim() ?? '',
		});
		const changed = t => mine && !!ann && (t.note !== (ann.note ?? '') || (!ann.cut && t.replace !== (ann.replace ?? null)));

		const actions = make('div', 'actions');
		const button = (label, cls, onClick) => {
			const b = make('button', cls, label);
			b.addEventListener('click', onClick);
			actions.append(b);
			return b;
		};
		if (ann) {
			if (mine)
				button('Delete', null, () => {
					send('remove', { id: ann.id });
					closePop();
				});
			if (ann.status === 'done')
				button('Reopen', null, () => {
					send('update', { id: ann.id, patch: { status: 'open' } });
					closePop();
				});
		} else if (!spot)
			button('Cut', null, () => {
				add(el, null, { cut: true, note: note.value.trim() });
				closePop();
			});
		actions.append(make('span', 'spacer'));
		button('Cancel', null, closePop);
		const save = button('Save', 'primary', () => {
			const t = typed();
			const where = spot;
			closePop(); // first, because sending redraws what is open
			if (!ann && (t.replace != null || t.note)) add(el, where, { replace: t.replace, note: t.note });
			if (changed(t)) send('update', { id: ann.id, patch: { note: t.note, ...(ann.cut ? {} : { replace: t.replace }) } });
			if (t.line) send('say', { id: ann.id, lineId: newId(), by: me, text: t.line });
		});
		pop.append(actions);
		const unsaved = make('div', 'unsaved', 'Not saved yet. Esc again throws it away.');
		unsaved.hidden = true;
		pop.append(unsaved);
		open = {
			ann,
			dirty: () => {
				const t = typed();
				return ann ? changed(t) || !!t.line : t.replace != null || !!t.note;
			},
			save: () => save.click(),
			warn: () => {
				unsaved.hidden = false;
				placePop();
			},
			warned: false,
		};
		pop.onkeydown = e => {
			if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save.click();
			if (e.key !== 'Escape') e.stopPropagation(); // the page's own shortcuts are not for what is typed here
		};

		pop.hidden = false;
		placePop();
		placeBox();
		placePins();
		(say ?? field ?? note).focus();
	}

	// The page may have to bring a mark into view first (another tab, a closed drawer). It hears of it, and then the
	// note opens on whatever is there.
	const goTo = a => {
		keepOpenNote();
		if (!active) setActive(true);
		window.dispatchEvent(new CustomEvent('redline:show', { detail: structuredClone(a) }));
		setTimeout(() => {
			locate();
			const el = (located.get(a.id) ?? []).find(x => x.isConnected && x.getBoundingClientRect().width > 0) ?? located.get(a.id)?.[0] ?? null;
			if (el) {
				for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
				el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
				if (isSpot(a)) {
					// A tall picture can be in the middle while the spot on it is not: first in the box it scrolls in, then in
					// the window.
					for (let b = el.parentElement; b && b !== document.body; b = b.parentElement) {
						if (b.scrollHeight <= b.clientHeight + 4 || !/auto|scroll/.test(getComputedStyle(b).overflowY)) continue;
						const r = b.getBoundingClientRect();
						b.scrollTop += pointOf(el, a).y - (r.top + r.height / 2);
						break;
					}
					const { y } = pointOf(el, a);
					if (y < 0 || y > innerHeight) window.scrollBy({ top: y - innerHeight / 2, behavior: 'instant' });
				}
			}
			requestAnimationFrame(() => openPop(el, list.find(x => x.id === a.id) ?? a));
		}, 80);
	};
	// A link to one mark: /page/#redline=<id>
	let hashDone = false;
	const openFromHash = () => {
		const id = hashDone ? null : /^#redline=(.+)$/.exec(location.hash)?.[1];
		const a = id && here().find(x => x.id === id);
		if (!a) return;
		hashDone = true;
		goTo(a);
	};

	// ---- a name, asked once ----
	const setName = next => {
		me = next;
		stored.set('localStorage', NAME, me);
		listen();
		refresh();
	};
	function askName() {
		if (canvas.querySelector('.veil')) return;
		const veil = make('div', 'veil');
		const card = make('form', 'ask');
		const label = make('label', null, 'What is your name?');
		const input = make('input');
		input.id = 'name';
		label.htmlFor = 'name';
		input.maxLength = MAX.name;
		input.value = me || CONFIG.suggest || '';
		input.autocomplete = 'given-name';
		const actions = make('div', 'actions');
		const go = make('button', 'primary', me ? 'Save' : 'Start');
		go.type = 'submit';
		actions.append(make('span', 'spacer'), go);
		card.append(label, make('p', null, 'It goes on your notes, so others know whose they are.'), input, actions);
		card.addEventListener('submit', e => {
			e.preventDefault();
			const next = norm(input.value).slice(0, MAX.name);
			if (!next) return input.focus();
			veil.remove();
			if (next !== me || !stored.get('localStorage', NAME)) setName(next);
		});
		veil.addEventListener('keydown', e => {
			e.stopPropagation();
			if (e.key === 'Escape' && me) veil.remove();
		});
		veil.append(card);
		canvas.append(veil);
		input.focus();
		input.select();
	}

	// ---- marking up, on and off ----
	const onMove = e => {
		if (!pop.hidden) return;
		hovered = inUi(e) || e.altKey || !markable(e.target) ? null : e.target;
		placeBox();
	};
	const onClick = e => {
		if (inUi(e) || !e.isTrusted || (e.target instanceof Element && e.target.closest(SKIP))) return; // a script's own click is not a reader's
		if (e.altKey) {
			// Alt-click goes through to the page. On a link the browser would download it, so the link is followed here.
			const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
			if (!a || !/^https?:$/.test(a.protocol)) return;
			e.preventDefault();
			e.stopPropagation();
			keepOpenNote();
			if (a.target === '_blank') window.open(a.href, '_blank', 'noopener');
			else location.assign(a.href);
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		keepOpenNote();
		const el = e.target;
		if (!markable(el)) {
			if (!pop.hidden) closePop();
			return;
		}
		if (isImage(el)) {
			const r = el.getBoundingClientRect();
			const part = (at, from, size) => (size ? Math.round(Math.min(1, Math.max(0, (at - from) / size)) * 10000) / 10000 : 0.5);
			openPop(el, null, { x: part(e.clientX, r.left, r.width), y: part(e.clientY, r.top, r.height) });
		} else openPop(el, null);
	};
	const onKey = e => {
		if (e.key !== 'Escape' || pop.hidden) return;
		e.stopPropagation(); // this Esc is for the note, not for the page
		if (open?.dirty() && !open.warned) {
			open.warned = true;
			open.warn();
		} else closePop();
	};
	let frame = 0;
	const onScroll = () => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			placeBox();
			placePins();
			placePop();
		});
	};

	const cursor = make('style', null, `body *:not(:is(${SKIP}), :is(${SKIP}) *) { cursor: crosshair !important; }`);
	const setActive = on => {
		active = on;
		stored.set('sessionStorage', ON, on ? '1' : '0');
		const method = on ? 'addEventListener' : 'removeEventListener';
		document[method]('click', onClick, true);
		document[method]('mousemove', onMove, true);
		window[method]('keydown', onKey, true);
		if (on) document.head.append(cursor);
		else {
			cursor.remove();
			keepOpenNote();
			closePop();
			hovered = null;
		}
		locate();
		render();
	};

	const start = () => {
		document.documentElement.append(host); // beside the body, so it is nobody's last child
		toggle.addEventListener('click', () => setActive(!active));
		for (const b of [notesBtn, hereBtn])
			b.addEventListener('click', () => {
				panelOpen = !panelOpen;
				renderPanel();
			});
		document.addEventListener(
			'click',
			e => {
				const b = e.target instanceof Element ? e.target.closest('[data-redline-pick]') : null;
				if (!b || !b.dataset.redlinePick || !me) return;
				e.preventDefault();
				const group = b.dataset.redlinePick;
				const value = valueOf(b);
				const on = !list.some(a => a.pick && own(a) && a.group === group && a.value === value); // picking it again takes it back
				send('pick', { page: page(), group, value, label: (b.dataset.redlineLabel || textOf(b) || value).slice(0, MAX.label), by: me, on });
			},
			true,
		);
		window.addEventListener('scroll', onScroll, true);
		window.addEventListener('resize', onScroll);
		document.addEventListener('toggle', onScroll, true);
		document.addEventListener('load', onScroll, true); // a picture arriving moves what is under it
		new ResizeObserver(onScroll).observe(document.body);
		// for a page that has changed what it shows
		window.addEventListener('redline:refresh', () => {
			locate();
			render();
		});

		// A browser keeps only a few lines open to one server, for all its tabs together. A tab nobody has looked at for
		// half a minute gives up its own, or the seventh tab would never load.
		let away;
		document.addEventListener('visibilitychange', () => {
			clearTimeout(away);
			if (document.hidden) away = setTimeout(hangUp, 30000);
			else if (!line) listen();
		});
		window.addEventListener('pagehide', () => {
			keepOpenNote(); // leaving with a note half written
			hangUp();
		});
		window.addEventListener('pageshow', e => {
			if (e.persisted) listen();
		});

		recall();
		const was = stored.get('sessionStorage', ON);
		setActive(was == null ? CONFIG.on === true : was === '1');
		listen();
		flush();
		setInterval(flush, 4000);
		if (!me) askName();
	};
	if (document.body) start();
	else document.addEventListener('DOMContentLoaded', start);
})();
