---
name: traverse-graph
description: Explore Aaron's Claude Wiki as a knowledge graph by following related documents and typed relations. Use for "what should I read before or after X", "what supports this claim", or building a reading path.
---

# Following the wiki's knowledge graph

Documents in this wiki are nodes. `related_docs` returns three kinds of links for one document. They mean different things, so do not mix them.

## The three link kinds

| Field | What it is | How to use it |
|---|---|---|
| `related` | Computed from shared concepts. `via: concept` lists the shared concepts as evidence. `via: folder` only means the two documents sit in the same series. | Good for "more on this topic". Not evidence of any logical relation. |
| `relations` | Declared by the author, from this document to `target`, with a `type` and an `evidenceRef` sentence that says where in the body the relation appears. | Use these for reasoning about order, support and replacement. |
| `citedBy` | Other documents that declare a relation pointing at this one. | Use it to walk relations backwards. |

## Relation types

- `prerequisite`: read this document before the target. The target builds on it.
- `implements`: this document describes an implementation of a concept or spec the target explains.
- `example-of`: this document is a concrete case of what the target describes.
- `evidence-for`: this document gives outside evidence for a claim the target makes.
- `supersedes`: this document replaces the target. Prefer this one.

## Recipes

- **Reading path to a document X.** Call `related_docs` on X and look in `citedBy` for `prerequisite` entries: those are the documents to read first. Repeat one level up if the user wants a full path.
- **What backs a claim in X.** Look in `citedBy` for `evidence-for` and `example-of` entries, then read those with `get_doc`.
- **Overview of an area.** Call `list_sections` first. A section is a series, and its documents are listed in reading order.
- **Is X current?** If any document `supersedes` X, read that one instead and tell the user.

## Keep in mind

- Thin connections are normal. Some documents have no declared relations at all, and that is not an error.
- Quote the `evidenceRef` when you explain why two documents are linked. It is the author's stated reason.
- Stop after two hops unless the user asks for more. Read documents with `get_doc` before drawing conclusions from link structure alone.
