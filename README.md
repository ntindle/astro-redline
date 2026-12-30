# astro-redline

Mark up a page while it runs in `astro dev`. Click anything to leave a note on it, cut it, or rewrite its text. Each mark is pinned to the page and saved to `.redline/annotations.json`, so you or a coding agent can work through them.

It's an app on Astro's dev toolbar. It only runs in `astro dev`, adds nothing to your build, and nothing leaves your machine.

No Astro? It also [serves any folder of static pages](#without-astro), for one person or several.

## Install

```sh
npm install --save-dev github:ntindle/astro-redline
```

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import redline from 'astro-redline';

export default defineConfig({
	integrations: [redline()],
});
```

Add `.redline/` to your `.gitignore`.

## Use

Turn on Redline in the dev toolbar (the speech bubble), then click anything on the page.

- **Note:** type in the Note box and hit Save.
- **Rewrite:** edit the text in the top box and hit Save. The box only appears on plain text.
- **Cut:** hit Cut.

Numbered pins mark open items. They turn green when they're done. Click a pin to change its note, delete it, or read the reply. The list in the bottom-right corner shows this page's marks and links to other pages that have open ones.

Alt-click follows links while Redline is on. Ctrl+Enter (⌘+Enter on a Mac) saves. Redline stays on across reloads and page changes.

## The file

`.redline/annotations.json` is a list of marks:

```json
[
	{
		"id": "f6e8e2d5-0cfa-467b-b13c-26bc952a46f8",
		"n": 4,
		"page": "/contributions/",
		"status": "open",
		"text": "A collaborative book on algorithms. I set up its CI.",
		"cut": false,
		"replace": "A collaborative book on algorithms.",
		"note": "",
		"reply": null,
		"selector": "#co-op > ul:nth-of-type(1) > li:nth-of-type(3) > div:nth-of-type(1) > span:nth-of-type(1)",
		"created": "2026-11-17T04:23:24.234Z"
	}
]
```

- `n` is the number on the pin.
- `text` is the element's text when it was marked.
- `cut` means remove it.
- `replace` is the new text, or `null`.
- `note` is anything else.

To handle a mark, make the change in your source, then set `status` to `"done"`. You can also write a `reply`, and it shows up when someone clicks the pin. The page picks up changes to the file while it's open.

Pins find their element by `selector`, or by `text` (or `replace`, once the rewrite is in) when the page has changed.

## Options

```js
redline({ file: '.redline/annotations.json' });
```

`file` is relative to the project root.

## Without Astro

One command serves any folder of static pages and lets people mark them up:

```sh
npx github:ntindle/astro-redline serve ./site
```

Open http://127.0.0.1:4380/ and turn on **Mark up** in the bottom-right corner. If the package is installed in your project, it's `npx astro-redline serve ./site`. The pages need no change: the server adds one script tag to the HTML it sends, and your files stay as they are.

It works like the toolbar app, with a few things more:

- **More than one person.** Everyone is asked their name once, and it goes on their marks. You can read and answer someone else's note, but the page only lets you change or delete your own. Changes show up on every open page, and the corner shows who else is here and on which page.
- **A talk under each note.** Anyone can reply. A reply from a person opens the note again.
- **Pins on pictures.** A click on a picture pins the note to that spot.
- **Nothing gets lost.** Clicking away from a half-written note saves it. A change that can't be sent stays in the browser and is sent again.

A name is what someone typed, not proof of who they are.

Marks are saved in `.redline/annotations.json` in the folder you run it from, in the same format. Beside it are `journal.jsonl`, with every change ever made, and `backup/`, with a copy of the file for each hour that had changes. If the file doesn't parse, it's kept as `annotations.json.unreadable-…` before a new one is written. Add `.redline/` to your `.gitignore`. The server never sends hidden files, or its own.

### Flags

| Flag | |
| --- | --- |
| `--port <port>` | The port to use. Default: `4380`. |
| `--host <address>` | Where to listen; more than one with commas. Default: `127.0.0.1`, so only this machine. |
| `--file <file>` | Where marks are saved. Default: `.redline/annotations.json`. |
| `--name <name>` | Your name, so you aren't asked for it. For when it's only you. |
| `--on` | Pages open with Mark up on. |
| `--no-inject` | Don't add the script tag. For pages that have `<script src="/_redline/page.js" defer></script>` themselves. |
| `--outside-port <port>` | A second port for people outside. See below. |
| `--funnel <port>` | Only if you use Tailscale. See below. |

**Anyone who can reach the first port can read and write the marks.** There is no password on it. Think of that before you use `--host`.

### What a page can say

All of these are optional.

| Attribute | |
| --- | --- |
| `data-redline-skip` | Nothing inside takes marks. Links and buttons there work as usual while Mark up is on. |
| `data-redline-image="cover"` | On an `<img>`: a name for the picture that stays the same when it moves or its address changes. The pin follows it, and shows on every copy. Without it, a picture is known by its `src`. |
| `data-redline-pick="header"` | A button that picks one version out of a group. Each person has one pick per group, across the whole site. Picking it again takes it back. |
| `data-redline-value="b"` | What this button picks. Default: its text. |
| `data-redline-label="Version B"` | How the pick is shown in the list. Default: the button's text. |

```html
<button data-redline-pick="header" data-redline-value="a">Pick A</button>
<button data-redline-pick="header" data-redline-value="b">Pick B</button>
```

A button you picked gets `data-redline-picked` and `aria-pressed="true"`. When others picked it, their names are in `data-redline-picked-by`, so you can show them:

```css
[data-redline-picked] { outline: 2px solid; }
[data-redline-picked-by]::after { content: ' · ' attr(data-redline-picked-by); }
```

The window gets a `redline:list` event with all marks and a `redline:people` event with who is here. `redline:show` comes before a mark is opened from the list, so a page can bring it into view first. If your page changes what it shows, send it `redline:refresh` and the pins find their places again. `/page/#redline=<id>` links to one mark. The CSS variables `--redline-right`, `--redline-left` and `--redline-bottom` move the controls.

### Answering notes

You can edit the file, as above. While people are writing, it's safer to answer through the server, so your answer can't overwrite a note someone is saving:

```sh
npx astro-redline reply answers.json --as "Ada"
```

```json
[{ "n": 4, "reply": "Done, it's one sentence now.", "status": "done" }]
```

`n` is the number on the pin. `status` is `done` unless you say `open`. `--as` is the name on the answers (default: `Agent`), `--dry` only says what would be sent, and `--url` is for a server on another port.

### People outside

`--outside-port 4381` opens a second door to the same pages and marks, for people who can't reach the first one. Every request there needs a key, and everything else answers "Not found". The key is made once and saved in `.redline/share-key`. The link is `/?k=<key>`; add `&as=Ada` to fill in a name. The key then moves into a cookie, which lasts 30 days and needs HTTPS.

- The door listens on this machine only. To let anyone in, point a tunnel at it that adds HTTPS.
- Everyone with the link can read everything and add marks. Their marks say `outside`, and they can't change or delete marks made on the first port.
- To shut everyone out, delete `.redline/share-key` and start the server again.

**Only if you use Tailscale:** with `--funnel 8443` (or `443`, or `10000`) as well, this opens that door to the internet with a Tailscale Funnel, waits until it works and prints the link:

```sh
npx astro-redline share on
npx astro-redline share off
```

It runs the `tailscale` command on the machine with the server, and leaves the port alone if something else is served there. The Funnel stays on when the server stops, so switch it off when you're done. Anyone who can reach the first port can switch it too (`POST /_redline/share`), and can see the link.

**The outside door and the Funnel switch have had no security review yet.** Don't put anything behind them that would hurt if it got out.

### New fields

All optional, and only there when they're used:

- `by` is who made the mark. `outside` is `true` when it came through the outside door.
- `x` and `y` are the spot on a picture, from 0 to 1. `image` is which picture.
- `thread` is the talk under a note: a list of `{ "id", "by", "text", "at" }`, with `answer: true` on lines sent by `reply`.
- `replyBy` is who wrote the `reply`.
- `pick: true` is a pick, not a note. `group` and `value` say what was picked, `text` is its label, and `n` is `0`.

The toolbar app in Astro keeps these fields but doesn't show them. A pick shows up there as a mark with the number 0.

## Notes

- Tested with Astro 6.
- In Astro, it talks to the dev server over Vite's HMR connection.
- The standalone server is tested with Node 22 and 24, on Linux and Windows. `npm test` runs its tests, and `node test/browser.mjs` tries it in a browser if you have Playwright.

## License

MIT
