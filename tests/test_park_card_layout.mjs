// The parked card, from session entries to the terminal: lib/park-card.ts draws made-up sessions
// ahead, scripts/lib/pi-park-card.zsh fits them to panes of many sizes, and every screen is held
// to the same rules (checkScreen). A failure prints the screen.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { cardStyle, cardVariants, encodeParkCard, sessionArc, traceRendererLoaded } from "../lib/park-card.ts";

assert.equal(await traceRendererLoaded, true, "Traceline's renderer loads from pine-of-glass");
const { initTheme, theme } = await import(new URL("../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js", import.meta.url).href);
initTheme("dark", false);

const LIBRARY = new URL("../scripts/lib/pi-park-card.zsh", import.meta.url).pathname;
const scratch = mkdtempSync(join(tmpdir(), "park-layout-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const user = (text) => ({ type: "message", message: { role: "user", content: text } });
const reply = (text) => ({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });
/** N tool calls with their results, with a line of text before every fourth. */
const steps = (n) => Array.from({ length: n }, (_, i) => [
	{ type: "message", message: { role: "assistant", stopReason: "toolUse", content: [
		...(i % 4 === 0 ? [{ type: "text", text: `Checking part ${i} of the billing export before changing anything else in it.` }] : []),
		i % 2 ? { type: "toolCall", id: `c${i}`, name: "read", arguments: { path: `/repo/src/billing/export-${i}.ts` } }
			: { type: "toolCall", id: `c${i}`, name: "bash", arguments: { command: `npm test -- billing/${i} && git diff --stat | tail -${i + 1}` } },
	] } },
	{ type: "message", message: { role: "toolResult", toolCallId: `c${i}`, content: [{ type: "text", text: "ok\n".repeat(i + 1) }] } },
]).flat();
const sentence = "The export now writes one row per invoice, and the totals match the ledger for every month we checked. ";
const list = (n) => Array.from({ length: n }, (_, i) => `- **Part ${i}:** ${sentence}`).join("\n");

const SESSIONS = {
	"one short exchange": [user("What does the export do?"), reply("It writes invoices to a CSV file.")],
	"a prompt with no reply yet": [user("Fix the billing export")],
	"yes to a question, then many steps and a long list": [
		user(`Look at the billing export. ${sentence.repeat(6)}`), reply("Found it."), user("go on"),
		reply(`${sentence.repeat(3)}\n\nThe other way is slower.\n\nShall I make the fix?`),
		user("yes make the fix"), ...steps(24), reply(`The fix is in.\n\n${list(9)}\n\nOne gap remains: ${sentence}`),
	],
	"a numbered list cut mid-way": [
		user("Plan the migration"), ...steps(6),
		reply(Array.from({ length: 40 }, (_, i) => `${i + 1}. ${i % 3 ? "Move a table." : sentence}`).join("\n")),
	],
	"a table and a code block": [
		user("Compare the options"), reply("Which ones?"), user("all of them"), ...steps(3),
		reply(`Here they are.\n\n| Option | Cost | Notes |\n|---|---|---|\n${Array.from({ length: 12 }, (_, i) => `| Option ${i} | £${i * 10} | ${i % 2 ? "Fast" : "Needs a longer explanation here"} |`).join("\n")}\n\n\`\`\`sh\n${"npm run export -- --month 2026-12 --format csv --out ./reports/december.csv\n".repeat(6)}\`\`\`\n\nI would take option 3.`),
	],
	"wide characters, links and unbroken text": [
		user("請求書の出力を直してください。".repeat(12)), reply("分かりました。🚀 進めますか？"), user("はい 👍"), ...steps(5),
		reply(`完了しました 🎉 [変更点](https://example.com/${"path/".repeat(30)})\n\n${"x".repeat(400)}\n\n${"合計は台帳と一致しています。".repeat(20)}`),
	],
	"no reply after many steps": [user("Run every check, please, and tell me which of them fail on main and which only fail here"), ...steps(30)],
};
const NAMES = { "one short exchange": "", "wide characters, links and unbroken text": "請求書の出力を直す".repeat(4) };
const DRAFTS = { "a table and a code block": `and compare ${"the running costs ".repeat(12)}`, "wide characters, links and unbroken text": "それから請求書も確認して".repeat(12) };
// Card widths, widths between them, and heights from too short for the arc to taller than it.
const SIZES = [20, 31, 47, 60, 80, 99, 120, 161].flatMap((cols) => [8, 12, 16, 20, 24, 30, 45, 70].map((rows) => [rows, cols]));

/** The bytes the card draws for NAME's session at each of SIZES. */
function draw(name) {
	const card = join(scratch, String(Object.keys(SESSIONS).indexOf(name)));
	mkdirSync(`${card}.d`);
	writeFileSync(card, encodeParkCard({ mode: "fullscreen", name: NAMES[name] ?? "Billing export", cwd: "/repo/services/billing", model: "model-x • high", style: cardStyle(theme, "high") }));
	for (const [width, text] of cardVariants(sessionArc(SESSIONS[name], "/repo"), { theme, cwd: "/repo" })) writeFileSync(`${card}.d/${width}`, text);
	const run = spawnSync("zsh", ["-fc", `
		zmodload zsh/datetime
		source $1
		stty() { print -r -- "$rows $cols" }
		pi_park_card_load $2 || exit 1
		draft=$3
		shift 3
		for rows cols in "$@"; do pi_park_card_draw waiting "$draft"; print -rn -- $'\\0'; done`,
		"zsh", LIBRARY, card, DRAFTS[name] ?? "", ...SIZES.flat().map(String)], { env: { ...process.env, LC_ALL: "en_US.UTF-8" }, encoding: "utf8", maxBuffer: 1 << 28 });
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stderr, "");
	return run.stdout.split("\0").slice(0, -1);
}

const segments = new Intl.Segmenter();
/** The screen the bytes draw: cells of { text, band }, and what went wrong putting them there. */
function screenOf(bytes, rows, cols) {
	const cells = Array.from({ length: rows }, () => Array(cols).fill(undefined));
	const faults = [];
	let row = 0, col = 0, band = false;
	for (const [token] of bytes.matchAll(/\x1b\[[0-9;:?]*[A-Za-z]|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)|[^\x1b]+|\x1b/g)) {
		const move = /^\x1b\[(?:(\d+);(\d+))?H$/.exec(token);
		if (move) { row = Number(move[1] ?? 1) - 1; col = Number(move[2] ?? 1) - 1; continue; }
		const colour = /^\x1b\[([0-9;:]*)m$/.exec(token);
		if (colour) {
			if (/^48[;:]/.test(colour[1])) band = true;
			else if (["", "0", "49"].includes(colour[1])) band = false;
			continue;
		}
		if (token.startsWith("\x1b")) {
			if (!/^\x1b\]8;|^\x1b\[(?:\?\d+[hl]|2J)$/.test(token)) faults.push(`unexpected escape ${JSON.stringify(token)}`);
			continue;
		}
		for (const { segment } of segments.segment(token)) {
			if (segment === "\r\n") { row++; col = 0; continue; }
			const width = visibleWidth(segment);
			if (row >= rows || col + width > cols) { faults.push(`row ${row + 1} runs past the edge at ${JSON.stringify(segment)}`); col += width; continue; }
			const under = cells[row][col];
			// The box's cursor block and a cut's mark are drawn over blank cells, nothing else is.
			if (under && under.text !== " ") faults.push(`row ${row + 1} column ${col + 1}: ${JSON.stringify(segment)} drawn over ${JSON.stringify(under.text)}`);
			cells[row][col] = { text: segment, band };
			for (let i = 1; i < width; i++) cells[row][col + i] = { text: "", band };
			col += width;
		}
	}
	const lines = cells.map((line) => line.map((cell) => cell?.text ?? " ").join("").trimEnd());
	return { lines, bands: cells.map((line) => line.some((cell) => cell?.band)), faults };
}

/** What is wrong with a card's screen, as sentences. */
function checkScreen({ lines, bands, faults }, rows, more) {
	const wrong = [...faults];
	if (!lines[rows - 4].startsWith("╭") || !lines[rows - 2].startsWith("╰")) wrong.push("the box is not above the bottom row");
	const last = lines.slice(0, rows - 4).findLastIndex((line, i) => line || bands[i]);
	const blank = (i) => !lines[i] && !bands[i];
	for (let i = 1; i < last; i++) if (blank(i) && blank(i - 1)) wrong.push(`rows ${i} and ${i + 1} are both blank inside the card`);
	// Text the card has but does not show, while rows stay free: steps beyond those the card never
	// had (MORE), or the start of the reply. Prompts and context have their own limits.
	const folded = Number(lines.map((line) => /^ ⋯ (\d+) more steps?$/.exec(line)?.[1]).find(Boolean) ?? 0);
	const cut = lines.slice(bands.lastIndexOf(true, last) + 1, last + 1).some((line) => /^ ?…/.test(line));
	const free = rows - 4 - 1 - (last + 1);
	if ((folded > more || cut) && free > 1) wrong.push(`${free} rows are free above the box though text was left out`);
	for (let i = 0; i <= last; i++) {
		if (lines[i].trim() !== "…") continue;
		if (!/^\s*([-*•]|\d+\.)\s/.test(lines[i + 1])) wrong.push(`row ${i + 1} is only a … and no list item follows`);
	}
	return wrong;
}

for (const name of Object.keys(SESSIONS)) {
	test(`the card for ${name} is sound at every pane size`, () => {
		const failures = [];
		const more = sessionArc(SESSIONS[name], "/repo").find((item) => item.kind === "more")?.count ?? 0;
		draw(name).forEach((bytes, i) => {
			const [rows, cols] = SIZES[i];
			const screen = screenOf(bytes, rows, cols);
			const wrong = checkScreen(screen, rows, more);
			if (wrong.length) failures.push(`${cols}x${rows}: ${wrong.join("; ")}\n${screen.lines.map((line) => `|${line}`).join("\n")}`);
		});
		assert.equal(failures.length, 0, `${failures.length} of ${SIZES.length} sizes:\n${failures.slice(0, 3).join("\n\n")}`);
	});
}
