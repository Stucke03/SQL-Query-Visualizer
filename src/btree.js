// ============================================================================
// B+Tree Index Builder & Point / Range Seek Tracer
// Builds a visualizable multi-level B+Tree over any table column so learners
// can see Root -> Internal/Leaf page traversal, separator pruning, and row pointers.
// ============================================================================

function compareValues(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

/**
 * Builds a deterministic B+Tree index over `rows` for `column`.
 * Leaf page capacity is tuned (max 2 keys per leaf, fanout 2-3) so small
 * educational tables (5-10 rows) produce a genuine multi-level tree with
 * visible branch pruning during point seeks and range scans.
 */
export function buildBTreeIndex(tableName, column, rows) {
  // Group non-null values into sorted distinct key buckets -> list of row indices
  const keyMap = new Map();
  const nullRowIndices = [];

  rows.forEach((row, rowIndex) => {
    const val = row[column];
    if (val === null || val === undefined) {
      nullRowIndices.push(rowIndex);
      return;
    }
    const mapKey = `${typeof val}:${String(val)}`;
    if (!keyMap.has(mapKey)) {
      keyMap.set(mapKey, { key: val, rowIndices: [], rowIds: [] });
    }
    const entry = keyMap.get(mapKey);
    entry.rowIndices.push(rowIndex);
    entry.rowIds.push(row.id ?? rowIndex + 1);
  });

  const sortedEntries = Array.from(keyMap.values()).sort((a, b) =>
    compareValues(a.key, b.key)
  );

  // Partition sorted entries into leaf pages of up to 2 keys each
  const leafCapacity = 2;
  const leaves = [];
  for (let i = 0; i < sortedEntries.length; i += leafCapacity) {
    const slice = sortedEntries.slice(i, i + leafCapacity);
    leaves.push({
      id: `leaf-${leaves.length}`,
      type: "leaf",
      level: 0,
      entries: slice,
      keys: slice.map((e) => e.key),
      minKey: slice[0].key,
      maxKey: slice[slice.length - 1].key,
      children: [],
    });
  }

  if (leaves.length === 0) {
    const emptyRoot = {
      id: "root-0",
      type: "leaf",
      level: 0,
      entries: [],
      keys: [],
      minKey: null,
      maxKey: null,
      children: [],
    };
    return {
      indexName: `idx_${tableName}_${column}`,
      table: tableName,
      column,
      root: emptyRoot,
      levels: [[emptyRoot]],
      allNodes: [emptyRoot],
      nullRowIndices,
      totalIndexedRows: rows.length - nullRowIndices.length,
    };
  }

  // Build internal levels bottom-up when there are > 1 leaves
  const levels = [leaves];
  let currentLevel = leaves;
  let depth = 1;

  while (currentLevel.length > 1) {
    const nextLevel = [];
    // Use fanout 2 (or 3 for final 3 nodes) so trees stay balanced and readable
    let idx = 0;
    while (idx < currentLevel.length) {
      const remaining = currentLevel.length - idx;
      const groupSize = remaining === 3 ? 3 : Math.min(2, remaining);
      const children = currentLevel.slice(idx, idx + groupSize);
      idx += groupSize;

      // Separator keys: minimum key of each child after the first
      const separators = children.slice(1).map((child) => child.minKey);
      nextLevel.push({
        id: `internal-L${depth}-${nextLevel.length}`,
        type: "internal",
        level: depth,
        keys: separators,
        separators,
        minKey: children[0].minKey,
        maxKey: children[children.length - 1].maxKey,
        children,
      });
    }
    levels.push(nextLevel);
    currentLevel = nextLevel;
    depth += 1;
  }

  const root = currentLevel[0];
  if (levels.length > 1) {
    root.id = "root-0";
    root.type = "root";
  }

  // Order levels top-down: root first, leaves last
  const topDownLevels = [...levels].reverse();
  const allNodes = topDownLevels.flat();

  // Link leaf siblings for range scan visualization
  for (let i = 0; i < leaves.length - 1; i++) {
    leaves[i].nextLeafId = leaves[i + 1].id;
  }

  return {
    indexName: `idx_${tableName}_${column}`,
    table: tableName,
    column,
    root,
    levels: topDownLevels,
    leaves,
    allNodes,
    nullRowIndices,
    totalIndexedRows: rows.length - nullRowIndices.length,
  };
}

/**
 * Evaluates whether a candidate key satisfies a range/point condition:
 * predicate: { op: '=' | '>' | '>=' | '<' | '<=' | 'BETWEEN' | 'IN', value, highValue, values }
 */
function keyMatchesPredicate(key, predicate) {
  const { op, value, highValue, values } = predicate;
  switch (op) {
    case "=":
      return compareValues(key, value) === 0;
    case ">":
      return compareValues(key, value) > 0;
    case ">=":
      return compareValues(key, value) >= 0;
    case "<":
      return compareValues(key, value) < 0;
    case "<=":
      return compareValues(key, value) <= 0;
    case "BETWEEN":
      return (
        compareValues(key, value) >= 0 && compareValues(key, highValue) <= 0
      );
    case "IN":
      return (values || []).some((v) => compareValues(key, v) === 0);
    default:
      return false;
  }
}

/**
 * Checks whether a subtree spanning [minKey, maxKey] can possibly intersect predicate.
 */
function subtreeIntersects(node, predicate) {
  if (node.minKey === null || node.maxKey === null) return false;
  const { op, value, highValue, values } = predicate;
  switch (op) {
    case "=":
      return (
        compareValues(value, node.minKey) >= 0 &&
        compareValues(value, node.maxKey) <= 0
      );
    case ">":
      return compareValues(node.maxKey, value) > 0;
    case ">=":
      return compareValues(node.maxKey, value) >= 0;
    case "<":
      return compareValues(node.minKey, value) < 0;
    case "<=":
      return compareValues(node.minKey, value) <= 0;
    case "BETWEEN":
      return (
        compareValues(node.maxKey, value) >= 0 &&
        compareValues(node.minKey, highValue) <= 0
      );
    case "IN":
      return (values || []).some(
        (v) =>
          compareValues(v, node.minKey) >= 0 &&
          compareValues(v, node.maxKey) <= 0
      );
    default:
      return true;
  }
}

function collectSubtreeIds(node, acc = []) {
  acc.push(node.id);
  for (const child of node.children || []) {
    collectSubtreeIds(child, acc);
  }
  return acc;
}

/**
 * Traces a B+Tree index lookup (point seek or range scan) and returns exact
 * visited nodes, pruned nodes, matched keys, and heap row pointers.
 */
export function traceBTreeSeek(btree, predicate) {
  const visitedNodeIds = [];
  const prunedNodeIds = [];
  const matchedLeafIds = [];
  const matchedKeys = [];
  const matchedRowIndices = [];
  const steps = [];

  if (
    predicate.op === "=" &&
    (predicate.value === null || predicate.value === undefined)
  ) {
    return {
      visitedNodeIds: [],
      prunedNodeIds: btree.allNodes.map((n) => n.id),
      matchedLeafIds: [],
      matchedKeys: [],
      matchedRowIndices: [],
      treeHops: 0,
      steps: [],
    };
  }

  function traverse(node) {
    visitedNodeIds.push(node.id);

    if (node.type === "leaf" || (node.entries && node.children.length === 0)) {
      const leafHits = [];
      for (const entry of node.entries || []) {
        if (keyMatchesPredicate(entry.key, predicate)) {
          matchedKeys.push(entry.key);
          matchedRowIndices.push(...entry.rowIndices);
          leafHits.push(entry);
        }
      }
      if (leafHits.length > 0) {
        matchedLeafIds.push(node.id);
      }
      steps.push({
        nodeId: node.id,
        nodeType: "leaf",
        keys: node.keys,
        matchedEntries: leafHits,
      });
      return;
    }

    steps.push({
      nodeId: node.id,
      nodeType: node.type,
      keys: node.keys,
    });

    // Determine which children intersect the search key/range; prune the rest
    node.children.forEach((child, childIdx) => {
      // For point equality, use separator routing so boundary ties pick exact branch(es)
      let shouldVisit = subtreeIntersects(child, predicate);
      if (predicate.op === "=") {
        const nextSep =
          childIdx < node.separators.length ? node.separators[childIdx] : null;
        const prevSep = childIdx > 0 ? node.separators[childIdx - 1] : null;
        const gePrev =
          prevSep === null || compareValues(predicate.value, prevSep) >= 0;
        const ltNext =
          nextSep === null || compareValues(predicate.value, nextSep) < 0;
        shouldVisit = gePrev && ltNext;
      }

      if (shouldVisit) {
        traverse(child);
      } else {
        collectSubtreeIds(child, prunedNodeIds);
      }
    });
  }

  traverse(btree.root);

  return {
    indexName: btree.indexName,
    table: btree.table,
    column: btree.column,
    predicate,
    visitedNodeIds,
    prunedNodeIds,
    matchedLeafIds,
    matchedKeys,
    matchedRowIndices,
    treeHops: visitedNodeIds.length,
    steps,
  };
}
