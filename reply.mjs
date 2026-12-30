// Answers notes through the running server, so an answer can never collide with a note someone is saving.
import { randomUUID } from 'node:crypto';

/**
 * @param {{ url: string, as?: string, answers: { n: number, reply: string, status?: 'open' | 'done' }[], dry?: boolean,
 *   log?: (line: string) => void }} options
 * @returns {Promise<number>} how many answers were not saved
 */
export async function reply({ url, as = 'Agent', answers, dry = false, log = console.log }) {
	const api = new URL('/_redline/marks', url);
	const ask = async init => {
		const res = await fetch(api, init);
		if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
		return res.json();
	};
	const ok = w =>
		w && Number.isInteger(w.n) && typeof w.reply === 'string' && w.reply.trim() && w.reply.length <= 4000 && [undefined, 'open', 'done'].includes(w.status);
	if (!Array.isArray(answers) || !answers.every(ok)) throw new Error('expected a list like [{ "n": 12, "reply": "Done.", "status": "done" }], with replies of at most 4000 characters');

	let list = await ask();
	let failed = 0;
	for (const { n, reply: words, status = 'done' } of answers) {
		const a = list.find(x => !x.pick && x.n === n);
		if (!a) {
			log(`#${n}: no such note`);
			failed++;
			continue;
		}
		// Once people have written under a note, an answer is the next line of that talk. Before that it is the note's reply.
		const thread = a.thread ?? [];
		const line = thread.at(-1);
		const said = line ? line.answer && line.text === words.trim() : a.reply === words;
		if (said && a.status === status) {
			log(`#${n}: already answered`);
			continue;
		}
		log(`#${n} on ${a.page}: ${words.replace(/\s+/g, ' ').slice(0, 70)}`);
		if (dry) continue;
		const change = line
			? { event: 'say', payload: { id: a.id, lineId: randomUUID(), by: as, text: words, answer: true, status } }
			: { event: 'reply', payload: { id: a.id, by: as, reply: words, status } };
		try {
			list = await ask({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) });
		} catch (err) {
			log(`   not saved: ${err.message}`);
			failed++;
		}
	}
	const open = list.filter(a => !a.pick && a.status !== 'done');
	log(open.length ? `${open.length} open: ${open.map(a => `#${a.n}${a.by ? ` (${a.by})` : ''}`).join(', ')}` : 'Nothing is open.');
	return failed;
}
