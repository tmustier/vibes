// Run the same Pi as the parent, including on laptops where Vibes omits devDependencies.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

process.once("disconnect", () => process.exit(1));
const [piDir, provider, id, thinkingLevel] = process.argv.slice(2);
const { entries, api, baseUrl } = await new Promise(resolve => process.once("message", resolve));
const { createAgentSession, DefaultResourceLoader, getAgentDir, initTheme, SessionManager } = await import(pathToFileURL(join(piDir, "dist/index.js")));
initTheme("dark", false);
// A summary needs provider and speed hooks, not a second set of session automation.
const wrappers = provider === "openai-codex" ? ["codex-provider", "fast-mode"] : ["claude-code", "anthropic-gzip"];
const resourceLoader = new DefaultResourceLoader({
	cwd: process.cwd(), agentDir: getAgentDir(), noExtensions: true, noSkills: true,
	additionalExtensionPaths: wrappers.map(name => fileURLToPath(new URL(`../extensions/${name}.ts`, import.meta.url))),
});
await resourceLoader.reload();
if (resourceLoader.getExtensions().errors.length) throw new Error("Provider unavailable");
const { session } = await createAgentSession({ resourceLoader, sessionManager: SessionManager.inMemory(process.cwd(), undefined, entries), thinkingLevel });
try {
	await session.bindExtensions({ onError: error => { throw error; } });
	// Claude Code models become available only once its extension has registered.
	if (session.model?.provider !== provider || session.model.id !== id) {
		const model = session.modelRuntime.getModel(provider, id);
		if (!model) throw new Error("Model unavailable");
		await session.setModel(model);
		session.setThinkingLevel(thinkingLevel);
	}
	if (session.model.api !== api || session.model.baseUrl !== baseUrl) throw new Error("Provider route changed");
	const result = await session.compact();
	await new Promise((resolve, reject) => process.send(result, error => error ? reject(error) : resolve()));
} finally {
	await session.dispose();
}
process.exit(0);
