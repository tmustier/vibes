import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const agent = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const personal = join(agent, "settings.json");
const template = new URL("../settings.template.json", import.meta.url);
const read = (file: string | URL) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
const { papercutRepo: inbox, workspaceRepo } = { ...read(template), ...read(personal) };

export const papercutRepo = typeof inbox === "string" ? inbox : undefined;
const path = workspaceRepo?.path;
export const workspacePath = typeof path === "string" ? path.replace(/^~(?=\/|$)/, homedir()) : "";
