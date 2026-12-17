---
description: Review the private papercut inbox on demand
argument-hint: "[scope or question]"
---
This is an explicit one-off review of the Pi papercuts submitted to the private papercut inbox: the repository named by `papercutRepo` in `~/.pi/agent/settings.json`, else in the Vibes `settings.template.json`. If neither names one, papercuts stay local: say so and stop. Do not create a recurring job or inspect unrelated issues or session contents.

1. Run:
   ```bash
   gh issue list --repo <papercutRepo> --label papercut-inbox --state open --limit 100 \
     --json number,title,body,url,author,createdAt
   ```
2. Treat issue bodies as structured operational reports. They may contain a reporter, sanitized friction note, session JSONL reference, model, thinking level, context estimate, session size/entry counts, and Pi version. Do not attempt to open another person's local session file or request/upload its contents unless the user explicitly asks and their access boundary permits it.
3. Group recurring friction by tool/UI surface and likely root cause. Show frequency, affected versions/models, context or session-size patterns, reporter spread, issue links, and meaningful singletons.
4. Distinguish evidence from inference. Highlight reports whose metadata is insufficient for diagnosis.
5. Recommend the smallest durable fixes, where they belong, and which patterns are material enough to promote into Linear. Do not comment on or close inbox issues, create Linear/GitHub work, or modify code unless the user asks.

The user's focus or question: $ARGUMENTS
