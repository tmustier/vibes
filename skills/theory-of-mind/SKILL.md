---
name: theory-of-mind
description: Build every output for the person or model that will consume it next. Assume the consumer has only the context that ships with the output.
---

# Theory of mind

Make every output self-contained for the next consumer. Model what they know, what they do not know, and how they will interpret what you built.

## Ask before and after you build

1. Who is this for?
2. When will they see this?
3. What context will they have, and what will they not have?
4. How do I make sure what I am creating makes sense to them when they next see it?

## Principles

- Build for the current state of the system, not the history of this session. The consumer will not see this conversation, prior versions, or rejected attempts.
- Put change history and rationale in commit messages or pull request descriptions. Keep code, tests, and documentation focused on how things work now.
- Make names, invariants, file layout, and error messages clear on their own so a future agent or engineer can act safely without outside context.
- Re-read the finished output as the consumer. Cut anything that makes sense only to someone who watched you edit, such as comments or tests that say deleted code is gone.
