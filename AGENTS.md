# Project instructions

mini-agent is a learning-first TypeScript project for understanding an Agent Harness from scratch.

- Keep the runtime independent of high-level agent frameworks. Add abstractions only when the current milestone needs them.
- Model-specific transport belongs in models; session/runtime code depends on ModelProvider, not vendor SDKs.
- Keep examples and tests self-contained; never read or commit real credentials. Use mock model responses for tests.
- Before implementing tools or side effects, define an enforceable permission boundary; the model must not decide its own authority.
- For each milestone, update README, add focused tests, and run pnpm check. If a check cannot run, state why.
- Prefer clear TypeScript, small modules and meaningful comments at protocol or lifecycle boundaries.
