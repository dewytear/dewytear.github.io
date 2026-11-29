// 생성 파일 — 직접 고치지 않는다. worker/skills/ 를 고친 뒤
//   python3 tools/build_mcp_skills.py
// 로 다시 만든다 (--check가 드리프트를 막는다).
export const SKILLS = [
  {
    "files": [
      {
        "digest": "sha256:39c111c4c1720e07b8c3c1a75997f6bb4727655ecc6a320aa5f0b6750cca5065",
        "mimeType": "text/markdown",
        "path": "SKILL.md",
        "size": 2282,
        "text": "---\nname: cite-wiki\ndescription: Answer a question from Aaron's Claude Wiki (dewytear.github.io) with correct citations and the wiki's own caveats. Use when the user asks what this wiki says about a topic, or wants sources from it.\n---\n\n# Answering from the wiki, with citations\n\nThis server gives read-only access to a public wiki about Claude Code, skills, MCP, harness engineering, LLM wikis and second brains, graph databases and AI news. Every document exists in Korean, English and Japanese. Follow these steps when you answer from it.\n\n## Steps\n\n1. **Search.** Call `search_docs` with two to four keywords and the user's language (`ko`, `en` or `ja`). Product and feature names work in any language. If nothing comes back, try the Korean term or a broader word once.\n2. **Read before you answer.** Call `get_doc` for at most three of the best results. The search result's summary is not enough to quote from.\n3. **Answer in the user's language**, and say which document each claim comes from.\n4. **Cite the page URL** that `get_doc` returns in its header (`url:`), together with the document title. Do not cite the MCP endpoint.\n5. **Give the date.** `get_doc` returns `created` and `updated`. Many documents are news about fast-moving products, so tell the user how old the document is when that matters.\n\n## Carry the caveats over\n\nMost documents end with a fact-check note (사실검증 노트, Fact-check notes, ファクトチェックのメモ). It says which facts were read from a primary source, which come from secondary coverage, and which examples the wiki made up for explanation. Keep those distinctions:\n\n- A number the note calls self-reported or unverified stays marked that way in your answer.\n- Code and config examples labeled as the wiki's own illustration are not the vendor's official examples. Say so.\n- Where the note says two sources disagree, report the disagreement instead of picking one.\n\n## Limits\n\n- If the wiki has nothing on the topic, say that. Do not answer from memory and present it as the wiki's content.\n- The content is licensed CC BY 4.0. Quoting and reuse are fine with attribution to \"Aaron's Claude Wiki\" and a link to the page.\n- Work logs (names starting with `wl-`) are Korean-only operational records, not reference material.\n"
      }
    ],
    "frontmatter": {
      "description": "Answer a question from Aaron's Claude Wiki (dewytear.github.io) with correct citations and the wiki's own caveats. Use when the user asks what this wiki says about a topic, or wants sources from it.",
      "name": "cite-wiki"
    },
    "name": "cite-wiki"
  },
  {
    "files": [
      {
        "digest": "sha256:6d295576db3319264c38907d4254b17d29b113a00782148d8e6042aace519947",
        "mimeType": "text/markdown",
        "path": "SKILL.md",
        "size": 2458,
        "text": "---\nname: traverse-graph\ndescription: Explore Aaron's Claude Wiki as a knowledge graph by following related documents and typed relations. Use for \"what should I read before or after X\", \"what supports this claim\", or building a reading path.\n---\n\n# Following the wiki's knowledge graph\n\nDocuments in this wiki are nodes. `related_docs` returns three kinds of links for one document. They mean different things, so do not mix them.\n\n## The three link kinds\n\n| Field | What it is | How to use it |\n|---|---|---|\n| `related` | Computed from shared concepts. `via: concept` lists the shared concepts as evidence. `via: folder` only means the two documents sit in the same series. | Good for \"more on this topic\". Not evidence of any logical relation. |\n| `relations` | Declared by the author, from this document to `target`, with a `type` and an `evidenceRef` sentence that says where in the body the relation appears. | Use these for reasoning about order, support and replacement. |\n| `citedBy` | Other documents that declare a relation pointing at this one. | Use it to walk relations backwards. |\n\n## Relation types\n\n- `prerequisite`: read this document before the target. The target builds on it.\n- `implements`: this document describes an implementation of a concept or spec the target explains.\n- `example-of`: this document is a concrete case of what the target describes.\n- `evidence-for`: this document gives outside evidence for a claim the target makes.\n- `supersedes`: this document replaces the target. Prefer this one.\n\n## Recipes\n\n- **Reading path to a document X.** Call `related_docs` on X and look in `citedBy` for `prerequisite` entries: those are the documents to read first. Repeat one level up if the user wants a full path.\n- **What backs a claim in X.** Look in `citedBy` for `evidence-for` and `example-of` entries, then read those with `get_doc`.\n- **Overview of an area.** Call `list_sections` first. A section is a series, and its documents are listed in reading order.\n- **Is X current?** If any document `supersedes` X, read that one instead and tell the user.\n\n## Keep in mind\n\n- Thin connections are normal. Some documents have no declared relations at all, and that is not an error.\n- Quote the `evidenceRef` when you explain why two documents are linked. It is the author's stated reason.\n- Stop after two hops unless the user asks for more. Read documents with `get_doc` before drawing conclusions from link structure alone.\n"
      }
    ],
    "frontmatter": {
      "description": "Explore Aaron's Claude Wiki as a knowledge graph by following related documents and typed relations. Use for \"what should I read before or after X\", \"what supports this claim\", or building a reading path.",
      "name": "traverse-graph"
    },
    "name": "traverse-graph"
  }
];
