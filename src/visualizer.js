// ============================================================================
// Relational Visual Canvas Renderer
// Renders JOIN Arena + SVG Bézier wires, Hierarchical B+Tree Index Explorer,
// GROUP BY / HAVING Aggregate Buckets, and Row Filter / Projection streams.
// ============================================================================

export function createCellValueNode(val) {
  if (val === null || val === undefined) {
    const pill = document.createElement("span");
    pill.className = "null-pill";
    pill.textContent = "NULL";
    return pill;
  }
  return document.createTextNode(String(val));
}

export function renderDataTable(columns, rows, options = {}) {
  const { rowClassFn, rowDataAttrFn, emptyText = "0 rows" } = options;

  const table = document.createElement("table");
  table.className = "data-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const col of columns) {
    const th = document.createElement("th");
    th.textContent = col;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  if (rows.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = Math.max(1, columns.length);
    td.style.color = "var(--ink-muted)";
    td.textContent = emptyText;
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    rows.forEach((rowEntry, idx) => {
      const cells = rowEntry.cells ? rowEntry.cells : rowEntry;
      const tr = document.createElement("tr");
      if (rowClassFn) {
        const cls = rowClassFn(rowEntry, idx);
        if (cls) tr.className = cls;
      }
      if (rowDataAttrFn) {
        const attrs = rowDataAttrFn(rowEntry, idx);
        for (const [k, v] of Object.entries(attrs || {})) {
          tr.setAttribute(k, String(v));
        }
      }
      for (const col of columns) {
        const td = document.createElement("td");
        td.appendChild(createCellValueNode(cells[col]));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
  }

  table.appendChild(tbody);
  return table;
}

/**
 * Renders an interactive B+Tree node hierarchy with SVG parent -> child edges.
 */
export function renderBTreeDiagram(btreeState, compact = false) {
  const {
    btree,
    predicateLabel,
    visitedNodeIds = [],
    activeNodeId = null,
    prunedNodeIds = [],
    matchedLeafIds = [],
  } = btreeState;

  const visitedSet = new Set(visitedNodeIds);
  const prunedSet = new Set(prunedNodeIds);
  const matchedLeafSet = new Set(matchedLeafIds);

  const card = document.createElement("div");
  card.className = "btree-diagram-card";

  const header = document.createElement("div");
  header.className = "btree-header-bar";

  const title = document.createElement("div");
  title.className = "btree-title";
  title.textContent = `B+Tree Index: ${btree.indexName} (${btree.table}.${btree.column})`;

  const predPill = document.createElement("span");
  predPill.className = "join-condition-pill";
  predPill.textContent = `Seek: ${predicateLabel}`;

  header.append(title, predPill);
  card.appendChild(header);

  const stage = document.createElement("div");
  stage.className = "btree-tree-stage";
  if (compact) {
    stage.style.gap = "1.4rem";
  }

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "btree-edges-svg");
  stage.appendChild(svg);

  const nodeElements = new Map();

  btree.levels.forEach((levelNodes) => {
    const rowEl = document.createElement("div");
    rowEl.className = "btree-level-row";

    for (const node of levelNodes) {
      const nodeEl = document.createElement("div");
      nodeEl.className = "btree-node";
      nodeEl.dataset.nodeId = node.id;

      if (matchedLeafSet.has(node.id)) {
        nodeEl.classList.add("is-matched");
      } else if (visitedSet.has(node.id)) {
        nodeEl.classList.add("is-visited");
      } else if (prunedSet.has(node.id)) {
        nodeEl.classList.add("is-pruned");
      }

      if (node.id === activeNodeId) {
        nodeEl.classList.add("is-active");
      }

      const typeLabel = document.createElement("span");
      typeLabel.className = "btree-node-type";
      typeLabel.textContent =
        node.type === "root"
          ? "Root Page"
          : node.type === "internal"
          ? "Branch Page"
          : "Leaf Page";

      const keysWrap = document.createElement("div");
      keysWrap.className = "btree-node-keys";
      for (const k of node.keys) {
        const kEl = document.createElement("span");
        kEl.className = "btree-key-cell";
        kEl.textContent = String(k);
        keysWrap.appendChild(kEl);
      }

      nodeEl.append(typeLabel, keysWrap);

      if (node.entries && node.entries.length > 0) {
        const ptrNote = document.createElement("span");
        ptrNote.className = "btree-ptr-note";
        const ptrSummary = node.entries
          .map((e) => `${e.key}->#${e.rowIds.join(",#")}`)
          .join("  ");
        ptrNote.textContent = ptrSummary;
        nodeEl.appendChild(ptrNote);
      }

      nodeElements.set(node.id, nodeEl);
      rowEl.appendChild(nodeEl);
    }

    stage.appendChild(rowEl);
  });

  card.appendChild(stage);

  // Draw parent-child edges once attached to layout
  const drawEdges = () => {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width === 0) return;

    svg.setAttribute("viewBox", `0 0 ${stageRect.width} ${stageRect.height}`);

    for (const parent of btree.allNodes) {
      if (!parent.children || parent.children.length === 0) continue;
      const pEl = nodeElements.get(parent.id);
      if (!pEl) continue;
      const pRect = pEl.getBoundingClientRect();
      const x1 = pRect.left + pRect.width / 2 - stageRect.left;
      const y1 = pRect.bottom - stageRect.top;

      for (const child of parent.children) {
        const cEl = nodeElements.get(child.id);
        if (!cEl) continue;
        const cRect = cEl.getBoundingClientRect();
        const x2 = cRect.left + cRect.width / 2 - stageRect.left;
        const y2 = cRect.top - stageRect.top;
        const midY = (y1 + y2) / 2;

        const path = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "path"
        );
        path.setAttribute(
          "d",
          `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`
        );

        let cls = "btree-edge";
        if (visitedSet.has(parent.id) && visitedSet.has(child.id)) {
          cls += " is-visited";
        } else if (prunedSet.has(child.id)) {
          cls += " is-pruned";
        }
        path.setAttribute("class", cls);
        svg.appendChild(path);
      }
    }
  };

  return { element: card, layoutCallback: drawEdges };
}

/**
 * Renders the side-by-side JOIN Arena with SVG Bézier curves connecting matched rows.
 */
function renderJoinStage(joinView) {
  const wrapper = document.createElement("div");

  const header = document.createElement("div");
  header.className = "join-arena-header";

  const condPill = document.createElement("div");
  condPill.className = "join-condition-pill";
  condPill.textContent = `${joinView.joinType} JOIN · ${joinView.algorithm} · ON ${joinView.conditionLabel}`;

  const legend = document.createElement("div");
  legend.className = "join-legend";

  const items = [
    { color: "var(--emerald)", text: "Matched pair" },
    { color: "var(--amber)", text: "NULL-padded outer row" },
    { color: "var(--coral)", text: "Unmatched (dropped)" },
  ];
  for (const item of items) {
    const span = document.createElement("span");
    const dot = document.createElement("span");
    dot.className = "legend-dot";
    dot.style.background = item.color;
    span.append(dot, document.createTextNode(item.text));
    legend.appendChild(span);
  }

  header.append(condPill, legend);
  wrapper.appendChild(header);

  const grid = document.createElement("div");
  grid.className = "join-stage-grid";

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "join-wires-svg");
  grid.appendChild(svg);

  const unmatchedLeftSet = new Set(joinView.unmatchedLeftIndices || []);
  const unmatchedRightSet = new Set(joinView.unmatchedRightIndices || []);
  const activeRightSet = new Set(joinView.activeRightIndices || []);
  const keepLeftUnmatched =
    joinView.joinType === "LEFT" || joinView.joinType === "FULL";
  const keepRightUnmatched =
    joinView.joinType === "RIGHT" || joinView.joinType === "FULL";

  // Left table card
  const leftCard = document.createElement("div");
  leftCard.className = "join-table-card is-left";
  const leftTitle = document.createElement("div");
  leftTitle.className = "join-table-title";
  const leftTitleLabel = document.createElement("span");
  leftTitleLabel.textContent = `Left: ${joinView.leftTable.label}`;
  const leftTitleCount = document.createElement("span");
  leftTitleCount.textContent = `${joinView.leftTable.rows.length} rows`;
  leftTitle.append(leftTitleLabel, leftTitleCount);
  const leftWrap = document.createElement("div");
  leftWrap.className = "join-table-wrap";

  const leftTableEl = renderDataTable(
    joinView.leftTable.columns,
    joinView.leftTable.rows,
    {
      rowDataAttrFn: (_, idx) => ({ "data-left-idx": idx }),
      rowClassFn: (_, idx) => {
        const classes = ["join-row"];
        if (idx === joinView.activeLeftIdx) {
          if (joinView.probeStatus === "match") classes.push("is-matched-active");
          else if (joinView.probeStatus === "null-right")
            classes.push("is-null-padded");
          else if (joinView.probeStatus === "miss") classes.push("is-dropped");
          else classes.push("is-probing");
        } else if (unmatchedLeftSet.has(idx)) {
          classes.push(keepLeftUnmatched ? "is-null-padded" : "is-dropped");
        }
        return classes.join(" ");
      },
    }
  );
  leftWrap.appendChild(leftTableEl);
  leftCard.append(leftTitle, leftWrap);

  // Middle spacer column (where SVG Bézier wires cross!)
  const gutter = document.createElement("div");
  gutter.setAttribute("aria-hidden", "true");

  // Right table card
  const rightCard = document.createElement("div");
  rightCard.className = "join-table-card is-right";
  const rightTitle = document.createElement("div");
  rightTitle.className = "join-table-title";
  const rightTitleLabel = document.createElement("span");
  rightTitleLabel.textContent = `Right: ${joinView.rightTable.label}`;
  const rightTitleCount = document.createElement("span");
  rightTitleCount.textContent = `${joinView.rightTable.rows.length} rows`;
  rightTitle.append(rightTitleLabel, rightTitleCount);
  const rightWrap = document.createElement("div");
  rightWrap.className = "join-table-wrap";

  const rightTableEl = renderDataTable(
    joinView.rightTable.columns,
    joinView.rightTable.rows,
    {
      rowDataAttrFn: (_, idx) => ({ "data-right-idx": idx }),
      rowClassFn: (_, idx) => {
        const classes = ["join-row"];
        if (activeRightSet.has(idx)) {
          classes.push(
            joinView.probeStatus === "null-left"
              ? "is-null-padded"
              : "is-matched-active"
          );
        } else if (unmatchedRightSet.has(idx)) {
          classes.push(keepRightUnmatched ? "is-null-padded" : "is-dropped");
        }
        return classes.join(" ");
      },
    }
  );
  rightWrap.appendChild(rightTableEl);
  rightCard.append(rightTitle, rightWrap);

  grid.append(leftCard, gutter, rightCard);
  wrapper.appendChild(grid);

  const layoutCallbacks = [];

  // Draw Bézier join wires across the gutter
  layoutCallbacks.push(() => {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const gridRect = grid.getBoundingClientRect();
    if (gridRect.width === 0 || window.innerWidth <= 760) return;

    svg.setAttribute("viewBox", `0 0 ${gridRect.width} ${gridRect.height}`);
    const leftCardRect = leftCard.getBoundingClientRect();
    const rightCardRect = rightCard.getBoundingClientRect();
    const x1 = leftCardRect.right - gridRect.left;
    const x2 = rightCardRect.left - gridRect.left;
    const ctrlOffset = Math.max(28, (x2 - x1) * 0.55);

    for (const conn of joinView.connections || []) {
      const lRow = leftTableEl.querySelector(
        `tr[data-left-idx="${conn.leftIdx}"]`
      );
      const rRow = rightTableEl.querySelector(
        `tr[data-right-idx="${conn.rightIdx}"]`
      );
      if (!lRow || !rRow) continue;

      const lRect = lRow.getBoundingClientRect();
      const rRect = rRow.getBoundingClientRect();
      const y1 = lRect.top + lRect.height / 2 - gridRect.top;
      const y2 = rRect.top + rRect.height / 2 - gridRect.top;

      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path"
      );
      path.setAttribute(
        "d",
        `M ${x1} ${y1} C ${x1 + ctrlOffset} ${y1}, ${x2 - ctrlOffset} ${y2}, ${x2} ${y2}`
      );
      path.setAttribute(
        "class",
        conn.status === "active-match" ? "join-wire is-active" : "join-wire"
      );
      svg.appendChild(path);

      // Endpoint dots
      for (const [cx, cy] of [
        [x1, y1],
        [x2, y2],
      ]) {
        const circle = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "circle"
        );
        circle.setAttribute("cx", String(cx));
        circle.setAttribute("cy", String(cy));
        circle.setAttribute(
          "r",
          conn.status === "active-match" ? "4" : "3"
        );
        circle.setAttribute("fill", "var(--emerald)");
        svg.appendChild(circle);
      }
    }
  });

  // If this step performed an Index Nested Loop B-Tree probe, render the live B-Tree below!
  if (joinView.btreeTrace) {
    const btreeRendered = renderBTreeDiagram(joinView.btreeTrace, true);
    btreeRendered.element.style.marginTop = "0.9rem";
    wrapper.appendChild(btreeRendered.element);
    layoutCallbacks.push(btreeRendered.layoutCallback);
  }

  return {
    element: wrapper,
    layoutCallback: () => layoutCallbacks.forEach((fn) => fn()),
  };
}

/**
 * Renders the standalone B+Tree Index Seek + Heap Table view (for indexed FROM/WHERE).
 */
function renderBTreeStage(btreeView) {
  const arena = document.createElement("div");
  arena.className = "btree-arena";

  const treeRendered = renderBTreeDiagram(btreeView, false);
  arena.appendChild(treeRendered.element);

  if (btreeView.sourceTable) {
    const matchedSet = new Set(btreeView.matchedRowIndices || []);
    const heapCard = document.createElement("div");
    heapCard.className = "tuple-stream-card";

    const head = document.createElement("div");
    head.className = "tuple-stream-header";
    const headLeft = document.createElement("span");
    headLeft.textContent = `Heap Table: ${btreeView.sourceTable.name} (only pointed rows are fetched)`;
    const headRight = document.createElement("span");
    headRight.className = "sub-caption";
    headRight.textContent = `${matchedSet.size} heap row(s) fetched`;
    head.append(headLeft, headRight);

    const tbl = renderDataTable(
      btreeView.sourceTable.columns,
      btreeView.sourceTable.rows,
      {
        rowClassFn: (_, idx) =>
          matchedSet.has(idx) ? "row-status-matched" : "",
      }
    );

    heapCard.append(head, tbl);
    arena.appendChild(heapCard);
  }

  return {
    element: arena,
    layoutCallback: treeRendered.layoutCallback,
  };
}

/**
 * Renders GROUP BY & HAVING buckets with member rows and running aggregates.
 */
function renderGroupStage(groupView) {
  const grid = document.createElement("div");
  grid.className = "buckets-grid";

  if (!groupView.buckets || groupView.buckets.length === 0) {
    const empty = document.createElement("div");
    empty.className = "tuple-stream-card";
    empty.style.padding = "1.2rem";
    empty.textContent = "0 surviving group buckets.";
    return { element: empty, layoutCallback: null };
  }

  for (const bucket of groupView.buckets) {
    const card = document.createElement("div");
    card.className = `bucket-card is-${bucket.status || "building"}`;

    const header = document.createElement("div");
    header.className = "bucket-header";

    const keyTitle = document.createElement("span");
    keyTitle.className = "bucket-key-title";
    keyTitle.textContent = bucket.keyLabel;

    const badge = document.createElement("span");
    badge.className = "col-type-badge";
    badge.textContent =
      bucket.status === "filtered"
        ? "Filtered by HAVING"
        : `${bucket.rowCount} row${bucket.rowCount === 1 ? "" : "s"}`;

    header.append(keyTitle, badge);

    const aggWrap = document.createElement("div");
    aggWrap.className = "bucket-aggregates";
    for (const agg of bucket.aggregates) {
      const chip = document.createElement("span");
      chip.className = "agg-chip";
      chip.textContent = `${agg.exprLabel} = ${
        agg.value === null ? "NULL" : agg.value
      }`;
      aggWrap.appendChild(chip);
    }

    const membersWrap = document.createElement("div");
    membersWrap.className = "bucket-members";
    membersWrap.appendChild(
      renderDataTable(
        bucket.memberTable.columns,
        bucket.memberTable.rows,
        { emptyText: "0 rows in group" }
      )
    );

    card.append(header, aggWrap, membersWrap);
    grid.appendChild(card);
  }

  return { element: grid, layoutCallback: null };
}

/**
 * Renders Scan, WHERE Filter, SELECT Projection, and ORDER BY stages.
 */
function renderTupleStreamStage(step) {
  const card = document.createElement("div");
  card.className = "tuple-stream-card";

  const header = document.createElement("div");
  header.className = "tuple-stream-header";

  const stageLabelMap = {
    scan: "Sequential Heap Table Access",
    filter: "WHERE Predicate Evaluation Stream",
    project: "SELECT Column Projection",
    sort: "ORDER BY / LIMIT Output Ordering",
  };

  const titleSpan = document.createElement("span");
  titleSpan.textContent = stageLabelMap[step.viewType] || "Pipeline Relation";
  const countSpan = document.createElement("span");
  countSpan.className = "sub-caption";
  countSpan.textContent = `${step.workingTable.rows.length} row(s) · ${step.workingTable.columns.length} col(s)`;

  header.append(titleSpan, countSpan);

  const scroll = document.createElement("div");
  scroll.style.overflowX = "auto";
  scroll.appendChild(
    renderDataTable(step.workingTable.columns, step.workingTable.rows, {
      rowClassFn: (row) => (row.status ? `row-status-${row.status}` : ""),
    })
  );

  card.append(header, scroll);
  return { element: card, layoutCallback: null };
}

/**
 * Top-level dispatcher rendering the active micro-step into `container`.
 */
export function renderStepToCanvas(container, step) {
  container.innerHTML = "";
  let rendered;

  if (step.viewType === "join" && step.joinView) {
    rendered = renderJoinStage(step.joinView);
  } else if (step.viewType === "btree" && step.btreeView) {
    rendered = renderBTreeStage(step.btreeView);
  } else if (step.viewType === "group" && step.groupView) {
    rendered = renderGroupStage(step.groupView);
  } else {
    rendered = renderTupleStreamStage(step);
  }

  container.appendChild(rendered.element);

  if (rendered.layoutCallback) {
    requestAnimationFrame(() => rendered.layoutCallback());
  }

  return rendered.layoutCallback;
}
