// Answers a message typed while the agent works, at once and without interrupting it. See lib/aside.ts.
// Named to load before queue-steer.ts, which handles messages typed mid-run.
import { feature } from "../lib/feature.ts";
import { createAside } from "../lib/aside.ts";

export default feature(import.meta.url, createAside());
