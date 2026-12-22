// Run the same Pi as the parent, including on Macs where Vibes omits devDependencies.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

process.once("disconnect", () => process.exit(1));
const [piDir, thinkingLevel] = process.argv.slice(2);
const { entries, model } = await new Promise(resolve => process.once("message", resolve));

async function compactCopy() {
	const { createAgentSession, DefaultResourceLoader, getAgentDir, initTheme, SessionManager } = await import(pathToFileURL(join(piDir, "dist/index.js")));
	initTheme("dark", false);
	// A summary needs provider and speed hooks, not a second set of session automation.
	const wrappers = model.provider === "openai-codex" ? ["codex-provider", "fast-mode"] : ["claude-code", "anthropic-gzip"];
	const resourceLoader = new DefaultResourceLoader({
		cwd: process.cwd(), agentDir: getAgentDir(), noExtensions: true, noSkills: true,
		additionalExtensionPaths: wrappers.map(name => fileURLToPath(new URL(`../extensions/${name}.ts`, import.meta.url))),
	});
	await resourceLoader.reload();
	const { errors } = resourceLoader.getExtensions();
	if (errors.length) throw new Error(`Provider unavailable: ${errors.map(({ error }) => error).join("; ")}`);
	// The parent's own model, not a lookup: this process's model list can lack a model the session is using.
	const { session } = await createAgentSession({ resourceLoader, sessionManager: SessionManager.inMemory(process.cwd(), undefined, entries), model, thinkingLevel });
	try {
		await session.bindExtensions({ onError: ({ error }) => { throw new Error(error); } });
		return await session.compact();
	} finally {
		await session.dispose();
	}
}

const reply = await compactCopy().then(result => ({ result }), error => ({ error: error instanceof Error ? error.message : String(error) }));
await new Promise((resolve, reject) => process.send(reply, error => error ? reject(error) : resolve()));
process.exit(0);
