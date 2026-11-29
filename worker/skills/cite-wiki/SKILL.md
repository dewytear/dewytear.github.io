---
name: cite-wiki
description: Answer a question from Aaron's Claude Wiki (dewytear.github.io) with correct citations and the wiki's own caveats. Use when the user asks what this wiki says about a topic, or wants sources from it.
---

# Answering from the wiki, with citations

This server gives read-only access to a public wiki about Claude Code, skills, MCP, harness engineering, LLM wikis and second brains, graph databases and AI news. Every document exists in Korean, English and Japanese. Follow these steps when you answer from it.

## Steps

1. **Search.** Call `search_docs` with two to four keywords and the user's language (`ko`, `en` or `ja`). Product and feature names work in any language. If nothing comes back, try the Korean term or a broader word once.
2. **Read before you answer.** Call `get_doc` for at most three of the best results. The search result's summary is not enough to quote from.
3. **Answer in the user's language**, and say which document each claim comes from.
4. **Cite the page URL** that `get_doc` returns in its header (`url:`), together with the document title. Do not cite the MCP endpoint.
5. **Give the date.** `get_doc` returns `created` and `updated`. Many documents are news about fast-moving products, so tell the user how old the document is when that matters.

## Carry the caveats over

Most documents end with a fact-check note (사실검증 노트, Fact-check notes, ファクトチェックのメモ). It says which facts were read from a primary source, which come from secondary coverage, and which examples the wiki made up for explanation. Keep those distinctions:

- A number the note calls self-reported or unverified stays marked that way in your answer.
- Code and config examples labeled as the wiki's own illustration are not the vendor's official examples. Say so.
- Where the note says two sources disagree, report the disagreement instead of picking one.

## Limits

- If the wiki has nothing on the topic, say that. Do not answer from memory and present it as the wiki's content.
- The content is licensed CC BY 4.0. Quoting and reuse are fine with attribution to "Aaron's Claude Wiki" and a link to the page.
- Work logs (names starting with `wl-`) are Korean-only operational records, not reference material.
