# @provon/guides

Guides rendered as agent-facing context and skill documents.

It owns:

- built-in and custom guide definitions and configuration normalization;
- the canonical `Rule` projection used by the unified Rules store;
- bounded rendering of enabled guides into a session-context block and a
  `SKILL.md` document.

It does not own:

- evaluating work or collecting results;
- persistence or HTTP routes (`@provon/api`, `@provon/meta-store`);
- agent delivery paths (`cli`, `dsh`, `mcp`).

The delivery path is:

```text
Guide[] -> renderGuidesContext/renderGuideSkill -> agent applies the rules that fit its current task
```
