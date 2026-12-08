# SQL Query Visualizer

**Live Demo:** [https://stucke03.github.io/SQL-Query-Visualizer/](https://stucke03.github.io/SQL-Query-Visualizer/)

An interactive, browser-based relational SQL execution playground showing how `JOIN`s, `GROUP BY` aggregations, `WHERE` / `HAVING` predicates, and `B+Tree` indexes filter and combine sample tables step by step in real logical pipeline order (`FROM -> JOIN -> WHERE -> GROUP BY -> HAVING -> SELECT -> ORDER BY -> LIMIT`).

## Highlights

- **Custom Client-Side SQL Parser & Execution Trace Engine** — Write live `SELECT` queries supporting `DISTINCT`, aliases, `INNER` / `LEFT` / `RIGHT` / `FULL OUTER` / `CROSS JOIN` (including chained 3-table joins), `WHERE` (`=`, `!=`, `<`, `<=`, `>`, `>=`, `AND`, `OR`, `NOT`, `IN`, `BETWEEN`, `LIKE`, `IS [NOT] NULL`), `GROUP BY`, `COUNT` / `SUM` / `AVG` / `MIN` / `MAX`, `HAVING`, `ORDER BY`, and `LIMIT`.
- **Animated JOIN Arena with SVG Bézier Connection Wires** — Inspect side-by-side left and right relations with live row-pair probes, matched PK/FK curves, `NULL`-padded outer rows, and 1-click JOIN rewrite pills (`INNER`, `LEFT`, `RIGHT`, `FULL OUTER`).
- **Interactive B+Tree Index Explorer & Live Cost Re-Planner** — Create or drop column indexes on the fly to watch the planner switch between **B+Tree Index Seek / Index Nested Loop** (with separator routing and branch pruning) and **Sequential Heap Table Scan**, complete with live read/hop cost comparisons.
- **Visual `GROUP BY` & `HAVING` Buckets** — Watch rows partition into group buckets with live running aggregate accumulators and `HAVING` bucket filtering.
- **3 Relational Schemas & Custom Row Insertion** — Switch between *E-Commerce Store*, *Engineering Org*, and *University Courses*, or insert new rows (including `NULL` foreign keys) directly in the browser.

## Project Structure

- `index.html` — Semantic HTML5 workbench layout
- `styles.css` — Vanilla CSS design system with light & dark themes
- `src/datasets.js` — Sample relational schemas, default index definitions, and 8 guided SQL lessons
- `src/btree.js` — Multi-level B+Tree builder and point/range traversal tracer
- `src/sqlParser.js` — Recursive-descent SQL tokenizer, AST parser, and clause locator
- `src/queryEngine.js` — Deterministic relational execution & physical plan trace generator
- `src/visualizer.js` — SVG JOIN wire renderer, B+Tree node diagram, and GROUP BY bucket views
- `src/app.js` — Editor, schema/index toggles, playback timeline, and keyboard shortcuts
- `tests/engine.test.mjs` — Automated unit test suite (`node:test`)

## Local Usage & Testing

```bash
# Run unit tests (Node.js 18+)
node --test tests/engine.test.mjs

# Serve locally
python3 -m http.server 8000
```
