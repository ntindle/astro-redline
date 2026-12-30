import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { after, folder } from './helpers.mjs';

const start = async (t, options = {}, files = {}) => {
	const dir = await folder(t, files);
	const file = path.join(dir, '.redline', 'annotations.json');
	const store = await openStore({ file, ...options });
	after(t, () => store.close());
	return { store, file, dir: path.dirname(file), read: async () => JSON.parse(await readFile(file, 'utf8')) };
};
const lines = async file => (await readFile(file, 'utf8')).trim().split('\n').map(l => JSON.parse(l));

test('a note is added, changed, done, reopened and removed', async t => {
	const { store, read } = await start(t);
	await store.change('add', { id: 'a', page: '/', text: 'Hello', note: 'Shorter', selector: 'body > p:nth-of-type(1)' });
	await store.change('add', { id: 'b', page: '/about/', text: 'About', cut: true });
	let [a, b] = await read();
	assert.deepEqual([a.n, a.status, a.note, a.cut, a.replace, a.reply], [1, 'open', 'Shorter', false, null, null]);
	assert.deepEqual([b.n, b.cut, b.page], [2, true, '/about/']);
	// without a name or a picture there are no fields for them: the same record index.mjs writes
	assert.deepEqual(Object.keys(a), ['id', 'n', 'page', 'status', 'text', 'cut', 'replace', 'note', 'reply', 'selector', 'created']);

	await store.change('update', { id: 'a', patch: { replace: 'Hi', status: 'done' } });
	[a] = await read();
	assert.deepEqual([a.replace, a.note, a.status], ['Hi', 'Shorter', 'done']);
	await store.change('update', { id: 'a', patch: { status: 'nonsense' } });
	assert.equal((await read())[0].status, 'done');
	await store.change('update', { id: 'a', patch: { status: 'open' } });
	assert.equal((await read())[0].status, 'open');

	await store.change('remove', { id: 'a' });
	assert.deepEqual((await read()).map(x => x.id), ['b']);
});

test('many changes at once are all kept, each with a number of its own', async t => {
	const { store, read } = await start(t);
	await Promise.all(Array.from({ length: 25 }, (_, i) => store.change('add', { id: `m${i}`, note: `Note ${i}` })));
	assert.deepEqual((await read()).map(a => a.n), Array.from({ length: 25 }, (_, i) => i + 1));
});

test('a change that arrives twice counts once', async t => {
	const { store, read } = await start(t);
	const twice = async (event, payload) => {
		await store.change(event, payload);
		await store.change(event, payload);
	};
	await twice('add', { id: 'a', note: 'Hello' });
	await twice('say', { id: 'a', lineId: 'l1', by: 'Ada', text: 'Why?' });
	await twice('pick', { group: 'color', value: 'red', by: 'Ada', on: true });
	const list = await read();
	assert.equal(list.length, 2);
	assert.equal(list[0].thread.length, 1);
	assert.equal(list[1].value, 'red');
});

test('a reply and the talk under a note', async t => {
	const { store, read } = await start(t);
	await store.change('add', { id: 'a', note: 'Shorter', by: 'Ada' });
	await store.change('reply', { id: 'a', reply: 'Done.', by: 'Helper', status: 'done' });
	let [a] = await read();
	assert.deepEqual([a.by, a.reply, a.replyBy, a.status], ['Ada', 'Done.', 'Helper', 'done']);

	await store.change('say', { id: 'a', by: 'Ben', text: ' Still long. ' });
	await store.change('say', { id: 'a', by: 'Ben', text: '   ' });
	[a] = await read();
	assert.equal(a.status, 'open', 'a person who writes wants an answer');
	assert.deepEqual(a.thread.map(l => [l.by, l.text]), [['Ben', 'Still long.']]);

	await store.change('say', { id: 'a', by: 'Helper', text: 'Cut again.', answer: true, status: 'done' });
	[a] = await read();
	assert.equal(a.status, 'done');
	assert.equal(a.thread[1].answer, true);
});

test('one pick per group for each person, and it can be taken back', async t => {
	const { store, read } = await start(t);
	const pick = (value, by, on = true, options = {}) => store.change('pick', { page: '/', group: 'color', value, label: value.toUpperCase(), by, on }, options);
	await pick('red', 'Ada');
	await pick('blue', 'Ben');
	await pick('green', 'Ada');
	await pick('blue', 'Ada', true, { outside: true });
	const picks = async () => (await read()).map(a => [a.by, a.value, a.outside === true]);
	assert.deepEqual(await picks(), [['Ben', 'blue', false], ['Ada', 'green', false], ['Ada', 'blue', true]]);
	const [ben] = await read();
	assert.deepEqual([ben.pick, ben.group, ben.text, ben.n], [true, 'color', 'BLUE', 0]);
	await pick('blue', 'Ada', false); // not what Ada picked on this side
	assert.equal((await read()).length, 3);
	await pick('green', 'Ada', false);
	assert.deepEqual(await picks(), [['Ben', 'blue', false], ['Ada', 'blue', true]]);
});

test('a pin on a picture has a spot from 0 to 1', async t => {
	const { store, read } = await start(t);
	await store.change('add', { id: 'a', image: 'cover', x: 0.123456, y: 7, note: 'Here' });
	await store.change('add', { id: 'b', image: 'cover', x: 'left', y: 0.5, note: 'No spot' });
	const [a, b] = await read();
	assert.deepEqual([a.image, a.x, a.y], ['cover', 0.1235, 1]);
	assert.ok(!('x' in b) && !('y' in b) && !('image' in b));
});

test('everything a browser sends is bounded, and unknown fields are dropped', async t => {
	const { store, read, dir } = await start(t);
	const long = 'x'.repeat(50_000);
	const all = Object.fromEntries(['id', 'page', 'text', 'replace', 'note', 'selector', 'image', 'by', 'group', 'value', 'label', 'lineId', 'extra'].map(k => [k, long]));
	await store.change('add', { ...all, x: 0.5, y: 0.5 });
	await store.change('pick', all);
	let [a, p] = await read();
	const sizes = Object.fromEntries(Object.entries(a).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v.length]));
	delete sizes.created;
	delete sizes.status;
	assert.deepEqual(sizes, { id: 64, page: 300, text: 2000, replace: 2000, note: 4000, selector: 1000, image: 300, by: 40 });
	assert.ok(!('extra' in a));
	assert.deepEqual([p.group.length, p.value.length, p.text.length, p.by.length], [200, 200, 400, 40]);

	await store.change('update', { id: a.id, patch: { note: long, replace: long, by: 'Ben', n: 99 } });
	await store.change('reply', { ...all, id: a.id, reply: long });
	for (let i = 0; i < 205; i++) await store.change('say', { id: a.id, by: long, text: i ? `Line ${i}` : long });
	[a] = await read();
	assert.deepEqual([a.note.length, a.replace.length, a.reply.length, a.n, a.by.length], [4000, 2000, 4000, 1, 40]);
	assert.equal(a.thread.length, 200);
	assert.equal(a.thread.at(-1).text, 'Line 204');
	assert.ok(Math.max(...(await lines(path.join(dir, 'journal.jsonl'))).map(l => JSON.stringify(l).length)) < 12_000);

	for (const odd of [null, 5, 'text', [], { id: {} }]) for (const event of ['add', 'update', 'remove', 'reply', 'say', 'pick']) await store.change(event, odd);
});

test('from outside, only a mark from outside can be changed', async t => {
	const { store, read } = await start(t);
	const outside = { outside: true };
	await store.change('add', { id: 'in', note: 'Mine', by: 'Ada', outside: true });
	await store.change('add', { id: 'out', note: 'Theirs', by: 'Ben' }, outside);
	await store.change('update', { id: 'in', patch: { note: 'Changed', status: 'done' } }, outside);
	await store.change('remove', { id: 'in' }, outside);
	await store.change('reply', { id: 'in', reply: 'Not from here' }, outside);
	await store.change('say', { id: 'in', by: 'Ada', text: 'Hello', answer: true, status: 'done' }, outside);
	const [a, b] = await read();
	assert.deepEqual([a.note, a.status, a.reply, 'outside' in a], ['Mine', 'open', null, false]);
	assert.deepEqual([a.thread[0].outside, 'answer' in a.thread[0]], [true, false]);
	assert.equal(b.outside, true);

	await store.change('update', { id: 'in', patch: { status: 'done' } });
	await store.change('update', { id: 'in', patch: { status: 'open' } }, outside);
	assert.equal((await read())[0].status, 'open', 'anyone can reopen a note');
	await store.change('update', { id: 'out', patch: { note: 'Better' } }, outside);
	assert.equal((await read())[1].note, 'Better');
	await store.change('remove', { id: 'out' }, outside);
	assert.equal((await read()).length, 1);
});

test('every change goes into the journal, and nothing else does', async t => {
	const { store, dir } = await start(t, { now: () => new Date('2031-05-06T07:08:09Z') });
	await store.change('add', { id: 'a', note: 'Hello', extra: 'dropped' });
	await store.change('remove', { id: 'nobody' });
	await store.change('remove', { id: 'a' });
	const journal = await lines(path.join(dir, 'journal.jsonl'));
	const at = '2031-05-06T07:08:09.000Z';
	assert.deepEqual(journal.map(l => [l.at, l.event, l.payload.id]), [[at, 'add', 'a'], [at, 'remove', 'a']]);
	assert.equal(journal[0].payload.note, 'Hello');
	assert.ok(!('extra' in journal[0].payload));
});

test('there is one copy of the file for each hour with changes', async t => {
	let now = new Date('2031-05-06T07:08:09Z');
	const { store, dir, file } = await start(t, { now: () => now });
	const copy = async hour => JSON.parse(await readFile(path.join(dir, 'backup', `annotations-2031-05-06-${hour}.json`), 'utf8')).length;
	await store.change('add', { id: 'a' });
	await store.change('add', { id: 'b' });
	assert.equal(await copy('07'), 1);
	now = new Date('2031-05-06T08:00:00Z');
	await store.change('add', { id: 'c' });
	assert.equal(await copy('08'), 3);

	// a server started again in the same hour leaves the first copy alone
	const again = await openStore({ file, now: () => now });
	after(t, () => again.close());
	await again.change('add', { id: 'd' });
	assert.equal(await copy('08'), 3);
	assert.equal((await readdir(path.join(dir, 'backup'))).length, 2);
});

test('a file that does not parse is kept aside, not overwritten', async t => {
	for (const broken of ['[{ "id": "a", "note": "Hel', '{ "not": "a list" }', '[null]']) {
		const said = [];
		const { store, dir, file, read } = await start(t, { log: line => said.push(line) }, { '.redline/annotations.json': broken });
		assert.deepEqual(await store.list(), []);
		assert.equal(await readFile(file, 'utf8'), broken, 'opening it changes nothing');
		await store.change('add', { id: 'b', note: 'New' });
		assert.deepEqual((await read()).map(a => a.id), ['b']);
		const aside = (await readdir(dir)).filter(f => f.startsWith('annotations.json.unreadable-'));
		assert.equal(aside.length, 1);
		assert.equal(await readFile(path.join(dir, aside[0]), 'utf8'), broken);
		assert.equal(said.length, 2);
	}
});

test('a file that breaks while the server runs costs no marks', async t => {
	const { store, file, dir, read } = await start(t);
	await store.change('add', { id: 'a', note: 'Hello' });
	await writeFile(file, '[{ "id": "a", "no');
	assert.deepEqual((await store.list()).map(a => a.id), ['a'], 'the page is not blanked');
	await store.change('add', { id: 'b' });
	assert.deepEqual((await read()).map(a => a.id), ['a', 'b']);
	assert.equal((await readdir(dir)).filter(f => f.includes('.unreadable-')).length, 1);
});

test('a file from the version before loads, and its fields survive', async t => {
	const old = [{ id: 'old', n: 7, page: '/', status: 'done', text: 'Hello', cut: false, replace: null, note: 'Hi', reply: 'Done.', selector: null, created: '2031-01-01T00:00:00.000Z', custom: 1 }];
	const { store, read } = await start(t, {}, { '.redline/annotations.json': `\uFEFF${JSON.stringify(old)}` });
	assert.deepEqual(await store.list(), old);
	await store.change('add', { id: 'new' });
	const list = await read();
	assert.deepEqual(list[0], old[0]);
	assert.equal(list[1].n, 8);
});

test('an edit to the file from outside is noticed and kept', async t => {
	const { store, file, read } = await start(t);
	await store.change('add', { id: 'a', note: 'Hello' });
	const seen = new Promise(done => store.onChange(list => list[0]?.status === 'done' && done(list)));
	const list = await read();
	list[0].status = 'done';
	list[0].reply = 'By hand.';
	await writeFile(file, JSON.stringify(list));
	assert.equal((await seen)[0].reply, 'By hand.');
	await store.change('add', { id: 'b' });
	assert.equal((await read())[0].reply, 'By hand.');
});
