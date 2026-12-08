// ============================================================================
// Step-by-Step Relational SQL Execution & Physical Plan Trace Engine
// Executes parsed SQL AST against in-memory relational datasets while recording
// every scan, B+Tree index probe, JOIN wire, WHERE predicate check, GROUP BY
// bucket accumulation, HAVING filter, SELECT projection, and ORDER BY sort.
// ============================================================================

import { buildBTreeIndex, traceBTreeSeek } from "./btree.js";
import { formatExpr, parseSQL } from "./sqlParser.js";

export class SQLExecutionError extends Error {
  constructor(message) {
    super(message);
    this.name = "SQLExecutionError";
  }
}

/**
 * Composite tuple representation during pipeline execution:
 * {
 *   id: string,
 *   byTable: { [aliasOrTable]: rowObjectOrNull },
 *   nullPaddedSide: null | "left" | "right",
 * }
 */

function createBaseTuple(alias, tableName, row, rowIdx) {
  const byTable = { [tableName]: row };
  if (alias && alias !== tableName) {
    byTable[alias] = row;
  }
  return {
    id: `${tableName}#${rowIdx}`,
    byTable,
    sourceIndices: { [alias || tableName]: rowIdx, [tableName]: rowIdx },
    nullPaddedSide: null,
  };
}

function mergeTuples(leftTuple, rightAlias, rightTableName, rightRow, rightIdx, nullSide = null) {
  const byTable = { ...leftTuple.byTable };
  byTable[rightTableName] = rightRow;
  if (rightAlias && rightAlias !== rightTableName) {
    byTable[rightAlias] = rightRow;
  }
  return {
    id: `${leftTuple.id}+${rightTableName}#${rightIdx ?? "null"}`,
    byTable,
    sourceIndices: {
      ...leftTuple.sourceIndices,
      [rightAlias || rightTableName]: rightIdx,
      [rightTableName]: rightIdx,
    },
    nullPaddedSide: nullSide || leftTuple.nullPaddedSide,
  };
}

function createNullLeftJoinTuple(tableSchemas, rightAlias, rightTableName, rightRow, rightIdx) {
  const byTable = {};
  const sourceIndices = {};
  for (const t of tableSchemas) {
    byTable[t.tableName] = null;
    if (t.alias) byTable[t.alias] = null;
    sourceIndices[t.tableName] = null;
    if (t.alias) sourceIndices[t.alias] = null;
  }
  byTable[rightTableName] = rightRow;
  if (rightAlias && rightAlias !== rightTableName) {
    byTable[rightAlias] = rightRow;
  }
  sourceIndices[rightTableName] = rightIdx;
  if (rightAlias) sourceIndices[rightAlias] = rightIdx;

  return {
    id: `null+${rightTableName}#${rightIdx}`,
    byTable,
    sourceIndices,
    nullPaddedSide: "left",
  };
}

function resolveColumnInTuple(tuple, tableRef, columnName, activeSchemas) {
  if (tableRef) {
    const schema = activeSchemas.find(
      (s) =>
        s.alias?.toLowerCase() === tableRef.toLowerCase() ||
        s.tableName.toLowerCase() === tableRef.toLowerCase()
    );
    if (!schema) {
      throw new SQLExecutionError(`Unknown table or alias '${tableRef}'.`);
    }
    const colMeta = schema.columns.find(
      (c) => c.name.toLowerCase() === columnName.toLowerCase()
    );
    if (!colMeta) {
      throw new SQLExecutionError(
        `Column '${columnName}' does not exist on '${tableRef}'.`
      );
    }
    const tableObj = tuple.byTable[schema.alias || schema.tableName] ?? tuple.byTable[schema.tableName];
    return tableObj ? tableObj[colMeta.name] ?? null : null;
  }

  // Unqualified column lookup across active schemas
  const matching = [];
  for (const s of activeSchemas) {
    const colMeta = s.columns.find(
      (c) => c.name.toLowerCase() === columnName.toLowerCase()
    );
    if (colMeta) {
      matching.push({ schema: s, colName: colMeta.name });
    }
  }

  if (matching.length === 0) {
    throw new SQLExecutionError(`Unknown column '${columnName}'.`);
  }
  if (matching.length > 1) {
    throw new SQLExecutionError(
      `Ambiguous column '${columnName}' — qualify it as '${matching[0].schema.alias || matching[0].schema.tableName}.${columnName}'.`
    );
  }

  const { schema, colName } = matching[0];
  const tableObj =
    tuple.byTable[schema.alias || schema.tableName] ??
    tuple.byTable[schema.tableName];
  return tableObj ? tableObj[colName] ?? null : null;
}

function computeAggregate(aggExpr, tuples, activeSchemas) {
  const { fn, distinct, arg } = aggExpr;

  if (fn === "COUNT" && arg.kind === "star") {
    return tuples.length;
  }

  let values = [];
  for (const t of tuples) {
    const val = resolveColumnInTuple(t, arg.table, arg.column, activeSchemas);
    if (val !== null && val !== undefined) {
      values.push(val);
    }
  }

  if (distinct) {
    const seen = new Set();
    values = values.filter((v) => {
      const k = `${typeof v}:${String(v)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  if (fn === "COUNT") {
    return values.length;
  }

  if (values.length === 0) {
    return null;
  }

  if (fn === "SUM") {
    return values.reduce((acc, v) => acc + Number(v), 0);
  }

  if (fn === "AVG") {
    const sum = values.reduce((acc, v) => acc + Number(v), 0);
    return Math.round((sum / values.length) * 100) / 100;
  }

  if (fn === "MIN") {
    return values.reduce((best, v) => (v < best ? v : best), values[0]);
  }

  if (fn === "MAX") {
    return values.reduce((best, v) => (v > best ? v : best), values[0]);
  }

  return null;
}

function evaluateOperand(expr, context) {
  const { tuple, groupTuples, activeSchemas, projectedRow } = context;

  if (expr.kind === "literal") {
    return expr.value;
  }

  if (expr.kind === "aggregate") {
    if (!groupTuples) {
      throw new SQLExecutionError(
        `Aggregate '${expr.label}' cannot be used in WHERE or ON (use HAVING after GROUP BY).`
      );
    }
    return computeAggregate(expr, groupTuples, activeSchemas);
  }

  if (expr.kind === "column") {
    // Allow alias lookup in HAVING or ORDER BY when projectedRow exists
    if (projectedRow && !expr.table && expr.column in projectedRow) {
      return projectedRow[expr.column];
    }
    const sourceTuple = tuple || (groupTuples && groupTuples[0]);
    if (!sourceTuple) return null;
    return resolveColumnInTuple(
      sourceTuple,
      expr.table,
      expr.column,
      activeSchemas
    );
  }

  return Boolean(evaluatePredicate(expr, context));
}

function likeToRegExp(pattern) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/%/g, ".*")
    .replace(/_/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function evaluatePredicate(expr, context) {
  if (!expr) return true;

  if (expr.kind === "logical") {
    if (expr.op === "AND") {
      return (
        evaluatePredicate(expr.left, context) &&
        evaluatePredicate(expr.right, context)
      );
    }
    return (
      evaluatePredicate(expr.left, context) ||
      evaluatePredicate(expr.right, context)
    );
  }

  if (expr.kind === "not") {
    return !evaluatePredicate(expr.expr, context);
  }

  if (expr.kind === "is_null") {
    const val = evaluateOperand(expr.expr, context);
    const isNull = val === null || val === undefined;
    return expr.negated ? !isNull : isNull;
  }

  if (expr.kind === "in") {
    const leftVal = evaluateOperand(expr.left, context);
    if (leftVal === null || leftVal === undefined) return false;
    const hit = expr.values.some((vExpr) => {
      const candidate = evaluateOperand(vExpr, context);
      return candidate !== null && leftVal === candidate;
    });
    return expr.negated ? !hit : hit;
  }

  if (expr.kind === "between") {
    const leftVal = evaluateOperand(expr.left, context);
    const lowVal = evaluateOperand(expr.low, context);
    const highVal = evaluateOperand(expr.high, context);
    if (leftVal === null || lowVal === null || highVal === null) return false;
    const inRange = leftVal >= lowVal && leftVal <= highVal;
    return expr.negated ? !inRange : inRange;
  }

  if (expr.kind === "like") {
    const leftVal = evaluateOperand(expr.left, context);
    const patVal = evaluateOperand(expr.pattern, context);
    if (leftVal === null || patVal === null) return false;
    const matched = likeToRegExp(patVal).test(String(leftVal));
    return expr.negated ? !matched : matched;
  }

  if (expr.kind === "binary") {
    const l = evaluateOperand(expr.left, context);
    const r = evaluateOperand(expr.right, context);
    // SQL three-valued logic: any comparison against NULL yields UNKNOWN (falsy)
    if (l === null || l === undefined || r === null || r === undefined) {
      return false;
    }
    switch (expr.op) {
      case "=":
        return l === r;
      case "!=":
        return l !== r;
      case "<":
        return l < r;
      case "<=":
        return l <= r;
      case ">":
        return l > r;
      case ">=":
        return l >= r;
      default:
        return false;
    }
  }

  return Boolean(evaluateOperand(expr, context));
}

/**
 * Formats an intermediate tuple list into `{ columns, rows }` for table display.
 */
function buildWorkingTable(tuples, activeSchemas, rowDecorator = null) {
  const multiTable = activeSchemas.length > 1;
  const colDefs = [];
  for (const s of activeSchemas) {
    const prefix = multiTable ? `${s.alias || s.tableName}.` : "";
    for (const c of s.columns) {
      colDefs.push({
        header: `${prefix}${c.name}`,
        schema: s,
        colName: c.name,
      });
    }
  }

  const rows = tuples.map((tuple, idx) => {
    const cells = {};
    for (const cd of colDefs) {
      const tableObj =
        tuple.byTable[cd.schema.alias || cd.schema.tableName] ??
        tuple.byTable[cd.schema.tableName];
      cells[cd.header] = tableObj ? tableObj[cd.colName] ?? null : null;
    }
    const decorated = rowDecorator ? rowDecorator(tuple, idx) : null;
    return {
      id: tuple.id,
      cells,
      status:
        decorated?.status ||
        (tuple.nullPaddedSide ? "null-padded" : "normal"),
      note: decorated?.note || "",
    };
  });

  return {
    columns: colDefs.map((c) => c.header),
    rows,
  };
}

/**
 * Detects if a WHERE predicate (or its top-level AND conjunct) can use an active
 * B+Tree index on a single base table (when there are no outer joins invalidating pushdown,
 * or for single-table queries).
 */
function findIndexableWhereConjunct(whereExpr, schema, activeIndexSet) {
  if (!whereExpr) return null;

  const conjuncts = [];
  function collectAnd(e) {
    if (e.kind === "logical" && e.op === "AND") {
      collectAnd(e.left);
      collectAnd(e.right);
    } else {
      conjuncts.push(e);
    }
  }
  collectAnd(whereExpr);

  const matchesSchemaCol = (colExpr) => {
    if (colExpr.kind !== "column") return null;
    if (
      colExpr.table &&
      colExpr.table.toLowerCase() !== schema.tableName.toLowerCase() &&
      colExpr.table.toLowerCase() !== (schema.alias || "").toLowerCase()
    ) {
      return null;
    }
    const found = schema.columns.find(
      (c) => c.name.toLowerCase() === colExpr.column.toLowerCase()
    );
    if (!found) return null;
    const idxKey = `${schema.tableName}.${found.name}`;
    return activeIndexSet.has(idxKey) ? found.name : null;
  };

  for (const c of conjuncts) {
    if (
      c.kind === "binary" &&
      ["=", ">", ">=", "<", "<="].includes(c.op) &&
      c.right.kind === "literal" &&
      c.right.value !== null
    ) {
      const colName = matchesSchemaCol(c.left);
      if (colName) {
        return {
          column: colName,
          predicate: { op: c.op, value: c.right.value },
          expr: c,
        };
      }
    }
    if (
      c.kind === "between" &&
      !c.negated &&
      c.low.kind === "literal" &&
      c.high.kind === "literal"
    ) {
      const colName = matchesSchemaCol(c.left);
      if (colName) {
        return {
          column: colName,
          predicate: {
            op: "BETWEEN",
            value: c.low.value,
            highValue: c.high.value,
          },
          expr: c,
        };
      }
    }
    if (
      c.kind === "in" &&
      !c.negated &&
      c.values.every((v) => v.kind === "literal" && v.value !== null)
    ) {
      const colName = matchesSchemaCol(c.left);
      if (colName) {
        return {
          column: colName,
          predicate: {
            op: "IN",
            values: c.values.map((v) => v.value),
          },
          expr: c,
        };
      }
    }
  }

  return null;
}

/**
 * Checks if a JOIN ON expression is an equi-join (`left.col = right.col` or `right.col = left.col`)
 * where the right table's join column has an active B+Tree index (for INNER or LEFT joins).
 */
function findIndexedEquiJoin(joinType, onExpr, leftSchemas, rightSchema, activeIndexSet) {
  if (!onExpr || !["INNER", "LEFT"].includes(joinType)) return null;
  if (onExpr.kind !== "binary" || onExpr.op !== "=") return null;
  if (onExpr.left.kind !== "column" || onExpr.right.kind !== "column") return null;

  const isRightCol = (colExpr) => {
    if (colExpr.table) {
      return (
        colExpr.table.toLowerCase() === rightSchema.tableName.toLowerCase() ||
        colExpr.table.toLowerCase() === (rightSchema.alias || "").toLowerCase()
      );
    }
    return rightSchema.columns.some(
      (c) => c.name.toLowerCase() === colExpr.column.toLowerCase()
    );
  };

  let leftColExpr = null;
  let rightColExpr = null;

  if (isRightCol(onExpr.right) && !isRightCol(onExpr.left)) {
    leftColExpr = onExpr.left;
    rightColExpr = onExpr.right;
  } else if (isRightCol(onExpr.left) && !isRightCol(onExpr.right)) {
    leftColExpr = onExpr.right;
    rightColExpr = onExpr.left;
  } else {
    return null;
  }

  const rightColMeta = rightSchema.columns.find(
    (c) => c.name.toLowerCase() === rightColExpr.column.toLowerCase()
  );
  if (!rightColMeta) return null;

  const idxKey = `${rightSchema.tableName}.${rightColMeta.name}`;
  if (!activeIndexSet.has(idxKey)) return null;

  return {
    leftColExpr,
    rightColumn: rightColMeta.name,
    indexKey: idxKey,
  };
}

function getDatasetTable(dataset, name) {
  const entry = Object.values(dataset.tables).find(
    (t) => t.name.toLowerCase() === name.toLowerCase()
  );
  if (!entry) {
    const valid = Object.keys(dataset.tables).join(", ");
    throw new SQLExecutionError(
      `Table '${name}' not found in ${dataset.name}. Available tables: ${valid}.`
    );
  }
  return entry;
}

/**
 * Main entry point: parses SQL, generates step-by-step execution trace + physical plan.
 * `activeIndexes`: Array of strings like `["customers.id", "orders.id", "orders.customer_id"]`
 */
export function executeAndTraceSQL(sql, dataset, activeIndexes = []) {
  const ast = parseSQL(sql);
  const activeIndexSet = new Set(activeIndexes);

  const steps = [];
  const stages = [];
  const planOperations = [];
  const usedIndexes = new Set();

  let rowReads = 0;
  let indexHops = 0;
  let comparisons = 0;

  let baselineRowReads = 0;
  let baselineComparisons = 0;

  function pushStep(stepData) {
    steps.push({
      id: `step-${steps.length + 1}`,
      index: steps.length,
      metricsSoFar: {
        rowReads,
        indexHops,
        comparisons,
        totalOps: rowReads + indexHops + comparisons,
      },
      ...stepData,
    });
  }

  // ==========================================================================
  // STAGE 1: FROM (Base Table Access — Seq Scan or Index Seek Pushdown)
  // ==========================================================================
  const fromTable = getDatasetTable(dataset, ast.from.table);
  const fromSchema = {
    tableName: fromTable.name,
    alias: ast.from.alias,
    columns: fromTable.columns,
  };
  const activeSchemas = [fromSchema];

  stages.push({ key: "FROM", label: "1. FROM" });
  baselineRowReads += fromTable.rows.length;

  // Single-table (or inner-only) index pushdown check on FROM table
  const canPushWhereIndexToFrom =
    ast.joins.length === 0 && ast.where !== null;
  const fromIndexCandidate = canPushWhereIndexToFrom
    ? findIndexableWhereConjunct(ast.where, fromSchema, activeIndexSet)
    : null;

  let workingTuples = [];
  let whereSatisfiedByFromIndex = false;

  if (fromIndexCandidate) {
    const btree = buildBTreeIndex(
      fromTable.name,
      fromIndexCandidate.column,
      fromTable.rows
    );
    const trace = traceBTreeSeek(btree, fromIndexCandidate.predicate);
    usedIndexes.add(btree.indexName);

    const predicateStr = formatExpr(fromIndexCandidate.expr);
    planOperations.push({
      type: "Index Seek",
      badge: "INDEX",
      target: `${btree.indexName} (${predicateStr})`,
      detail: `${trace.treeHops} B-Tree page hops -> ${trace.matchedRowIndices.length} heap row reads (pruned ${trace.prunedNodeIds.length} nodes)`,
    });

    // Emit progressive B-Tree traversal steps so learners watch root -> leaf -> heap
    trace.steps.forEach((tStep, sIdx) => {
      indexHops += 1;
      const visitedSoFar = trace.visitedNodeIds.slice(0, sIdx + 1);
      const isLastTreeStep = sIdx === trace.steps.length - 1;
      if (isLastTreeStep) {
        rowReads += trace.matchedRowIndices.length;
      }

      const partialIndices = isLastTreeStep ? trace.matchedRowIndices : [];
      const partialTuples = partialIndices.map((rIdx) =>
        createBaseTuple(fromSchema.alias, fromTable.name, fromTable.rows[rIdx], rIdx)
      );

      pushStep({
        stage: "FROM",
        clauseKey: "FROM",
        isStageSummary: isLastTreeStep,
        viewType: "btree",
        title:
          tStep.nodeType === "leaf"
            ? `B-Tree Leaf Scan on ${btree.indexName}: keys [${tStep.keys.join(", ")}]`
            : `B-Tree Root/Internal Routing on ${btree.indexName}: separators [${tStep.keys.join(", ")}]`,
        detail:
          tStep.nodeType === "leaf"
            ? `Leaf page yields ${tStep.matchedEntries.reduce((n, e) => n + e.rowIndices.length, 0)} matching row pointer(s) for ${predicateStr}.`
            : `Comparing search range (${predicateStr}) against separator keys to prune non-matching branches.`,
        btreeView: {
          btree,
          predicateLabel: predicateStr,
          visitedNodeIds: visitedSoFar,
          activeNodeId: tStep.nodeId,
          prunedNodeIds: isLastTreeStep ? trace.prunedNodeIds : [],
          matchedLeafIds: trace.matchedLeafIds.filter((id) =>
            visitedSoFar.includes(id)
          ),
          matchedRowIndices: partialIndices,
          sourceTable: {
            name: fromTable.name,
            columns: fromTable.columns.map((c) => c.name),
            rows: fromTable.rows,
          },
        },
        workingTable: buildWorkingTable(partialTuples, activeSchemas, () => ({
          status: "matched",
        })),
      });
    });

    workingTuples = trace.matchedRowIndices.map((rIdx) =>
      createBaseTuple(fromSchema.alias, fromTable.name, fromTable.rows[rIdx], rIdx)
    );

    // If WHERE was solely this single comparison, mark it satisfied; still run WHERE stage if compound
    if (ast.where === fromIndexCandidate.expr) {
      whereSatisfiedByFromIndex = true;
    }
  } else {
    rowReads += fromTable.rows.length;
    workingTuples = fromTable.rows.map((row, rIdx) =>
      createBaseTuple(fromSchema.alias, fromTable.name, row, rIdx)
    );

    planOperations.push({
      type: "Sequential Scan",
      badge: "SCAN",
      target: fromTable.name,
      detail: `Read all ${fromTable.rows.length} rows sequentially from ${fromTable.name}`,
    });

    pushStep({
      stage: "FROM",
      clauseKey: "FROM",
      isStageSummary: true,
      viewType: "scan",
      title: `Sequential Scan on '${fromTable.name}' (${fromTable.rows.length} rows)`,
      detail:
        ast.joins.length === 0 && ast.where
          ? `No active B-Tree index matched the WHERE filter on '${fromTable.name}', so all ${fromTable.rows.length} heap rows are loaded.`
          : `Loaded ${fromTable.rows.length} base rows from '${fromTable.name}' into the execution pipeline.`,
      workingTable: buildWorkingTable(workingTuples, activeSchemas),
    });
  }

  // ==========================================================================
  // STAGE 2: JOINs (Supports INNER, LEFT, RIGHT, FULL OUTER, CROSS & Multi-Join)
  // ==========================================================================
  if (ast.joins.length > 0) {
    stages.push({
      key: "JOIN",
      label: `${stages.length + 1}. JOIN`,
    });

    ast.joins.forEach((joinClause, joinIdx) => {
      const rightTable = getDatasetTable(dataset, joinClause.table);
      const rightSchema = {
        tableName: rightTable.name,
        alias: joinClause.alias,
        columns: rightTable.columns,
      };

      const leftSchemasSnapshot = [...activeSchemas];
      const combinedSchemas = [...activeSchemas, rightSchema];

      // Build display representations of Left input relation and Right base table
      const leftDisplayTable = buildWorkingTable(
        workingTuples,
        leftSchemasSnapshot
      );
      const rightDisplayTable = {
        label: rightSchema.alias
          ? `${rightTable.name} (${rightSchema.alias})`
          : rightTable.name,
        tableName: rightTable.name,
        columns: rightTable.columns.map((c) => c.name),
        rows: rightTable.rows,
      };
      const leftLabel =
        leftSchemasSnapshot.length === 1
          ? leftSchemasSnapshot[0].alias
            ? `${leftSchemasSnapshot[0].tableName} (${leftSchemasSnapshot[0].alias})`
            : leftSchemasSnapshot[0].tableName
          : leftSchemasSnapshot.map((s) => s.alias || s.tableName).join(" ⋈ ");

      const conditionLabel = joinClause.on
        ? formatExpr(joinClause.on)
        : "Cartesian Product (all pairs)";

      // Baseline cost without indexes: full nested loop scan of right table per left tuple
      baselineRowReads += workingTuples.length * rightTable.rows.length;
      baselineComparisons += workingTuples.length * rightTable.rows.length;

      // Check if an active B-Tree index on rightTable supports Index Nested Loop Join
      const indexedEqui = findIndexedEquiJoin(
        joinClause.type,
        joinClause.on,
        leftSchemasSnapshot,
        rightSchema,
        activeIndexSet
      );

      const btreeForJoin = indexedEqui
        ? buildBTreeIndex(
            rightTable.name,
            indexedEqui.rightColumn,
            rightTable.rows
          )
        : null;

      if (btreeForJoin) {
        usedIndexes.add(btreeForJoin.indexName);
        planOperations.push({
          type: `Index Nested Loop (${joinClause.type} JOIN)`,
          badge: "INDEX JOIN",
          target: `${rightTable.name} via ${btreeForJoin.indexName}`,
          detail: `Probes ${btreeForJoin.indexName} for each of ${workingTuples.length} left row(s) on ${conditionLabel}`,
        });
      } else {
        planOperations.push({
          type: `Nested Loop (${joinClause.type} JOIN)`,
          badge: "JOIN SCAN",
          target: `${rightTable.name}`,
          detail: `Scans ${rightTable.rows.length} '${rightTable.name}' rows per left row on ${conditionLabel}`,
        });
      }

      const joinedTuples = [];
      const connections = [];
      const unmatchedLeftIndices = [];
      const matchedRightIndexSet = new Set();

      workingTuples.forEach((leftTuple, lIdx) => {
        let matchedCountForLeft = 0;

        if (btreeForJoin && indexedEqui) {
          // Index Nested Loop Probe!
          const lookupKey = evaluateOperand(indexedEqui.leftColExpr, {
            tuple: leftTuple,
            activeSchemas: leftSchemasSnapshot,
          });

          const seekTrace = traceBTreeSeek(btreeForJoin, {
            op: "=",
            value: lookupKey,
          });
          indexHops += seekTrace.treeHops;
          rowReads += seekTrace.matchedRowIndices.length;
          comparisons += Math.max(1, seekTrace.matchedRowIndices.length);

          if (seekTrace.matchedRowIndices.length > 0) {
            for (const rIdx of seekTrace.matchedRowIndices) {
              matchedCountForLeft++;
              matchedRightIndexSet.add(rIdx);
              const merged = mergeTuples(
                leftTuple,
                rightSchema.alias,
                rightTable.name,
                rightTable.rows[rIdx],
                rIdx
              );
              joinedTuples.push(merged);
              connections.push({
                leftIdx: lIdx,
                rightIdx: rIdx,
                status: "matched",
              });
            }

            const firstHitIdx = seekTrace.matchedRowIndices[0];
            pushStep({
              stage: "JOIN",
              clauseKey: "JOIN",
              isStageSummary: false,
              viewType: "join",
              title: `${joinClause.type} JOIN Index Hit: left row #${lIdx + 1} (${indexedEqui.leftColExpr.label} = ${lookupKey}) -> ${seekTrace.matchedRowIndices.length} match(es)`,
              detail: `Probed ${btreeForJoin.indexName} (${seekTrace.treeHops} B-Tree hops, ${seekTrace.prunedNodeIds.length} nodes pruned) and linked ${seekTrace.matchedRowIndices.length} '${rightTable.name}' row(s).`,
              joinView: {
                joinType: joinClause.type,
                joinIndex: joinIdx,
                algorithm: `Index Nested Loop (${btreeForJoin.indexName})`,
                conditionLabel,
                leftTable: { label: leftLabel, ...leftDisplayTable },
                rightTable: rightDisplayTable,
                activeLeftIdx: lIdx,
                activeRightIndices: seekTrace.matchedRowIndices,
                probeStatus: "match",
                connections: connections.map((c) => ({
                  ...c,
                  status:
                    c.leftIdx === lIdx ? "active-match" : "matched",
                })),
                unmatchedLeftIndices: [...unmatchedLeftIndices],
                unmatchedRightIndices: [],
                btreeTrace: {
                  btree: btreeForJoin,
                  predicateLabel: `${rightTable.name}.${indexedEqui.rightColumn} = ${lookupKey ?? "NULL"}`,
                  visitedNodeIds: seekTrace.visitedNodeIds,
                  prunedNodeIds: seekTrace.prunedNodeIds,
                  matchedLeafIds: seekTrace.matchedLeafIds,
                  matchedRowIndices: seekTrace.matchedRowIndices,
                },
              },
              workingTable: buildWorkingTable(
                joinedTuples,
                combinedSchemas,
                (t, idx) =>
                  idx >= joinedTuples.length - seekTrace.matchedRowIndices.length
                    ? { status: "matched" }
                    : null
              ),
            });
          } else {
            // 0 index hits for this left row
            if (joinClause.type === "LEFT" || joinClause.type === "FULL") {
              unmatchedLeftIndices.push(lIdx);
              const padded = mergeTuples(
                leftTuple,
                rightSchema.alias,
                rightTable.name,
                null,
                null,
                "right"
              );
              joinedTuples.push(padded);

              pushStep({
                stage: "JOIN",
                clauseKey: "JOIN",
                isStageSummary: false,
                viewType: "join",
                title: `${joinClause.type} JOIN No Match: left row #${lIdx + 1} (${indexedEqui.leftColExpr.label} = ${lookupKey ?? "NULL"}) -> NULL-padded`,
                detail: `${btreeForJoin.indexName} confirmed 0 matches in '${rightTable.name}'. Because this is a ${joinClause.type} JOIN, left row #${lIdx + 1} is kept with NULL '${rightTable.name}' columns.`,
                joinView: {
                  joinType: joinClause.type,
                  joinIndex: joinIdx,
                  algorithm: `Index Nested Loop (${btreeForJoin.indexName})`,
                  conditionLabel,
                  leftTable: { label: leftLabel, ...leftDisplayTable },
                  rightTable: rightDisplayTable,
                  activeLeftIdx: lIdx,
                  activeRightIndices: [],
                  probeStatus: "null-right",
                  connections: [...connections],
                  unmatchedLeftIndices: [...unmatchedLeftIndices],
                  unmatchedRightIndices: [],
                  btreeTrace: {
                    btree: btreeForJoin,
                    predicateLabel: `${rightTable.name}.${indexedEqui.rightColumn} = ${lookupKey ?? "NULL"}`,
                    visitedNodeIds: seekTrace.visitedNodeIds,
                    prunedNodeIds: seekTrace.prunedNodeIds,
                    matchedLeafIds: seekTrace.matchedLeafIds,
                    matchedRowIndices: [],
                  },
                },
                workingTable: buildWorkingTable(
                  joinedTuples,
                  combinedSchemas,
                  (t, idx) =>
                    idx === joinedTuples.length - 1
                      ? { status: "null-padded" }
                      : null
                ),
              });
            } else {
              unmatchedLeftIndices.push(lIdx);
              pushStep({
                stage: "JOIN",
                clauseKey: "JOIN",
                isStageSummary: false,
                viewType: "join",
                title: `${joinClause.type} JOIN No Match: left row #${lIdx + 1} (${indexedEqui.leftColExpr.label} = ${lookupKey ?? "NULL"}) -> Dropped`,
                detail: `${btreeForJoin.indexName} found 0 matches in '${rightTable.name}'. INNER JOIN discards unmatched left rows.`,
                joinView: {
                  joinType: joinClause.type,
                  joinIndex: joinIdx,
                  algorithm: `Index Nested Loop (${btreeForJoin.indexName})`,
                  conditionLabel,
                  leftTable: { label: leftLabel, ...leftDisplayTable },
                  rightTable: rightDisplayTable,
                  activeLeftIdx: lIdx,
                  activeRightIndices: [],
                  probeStatus: "miss",
                  connections: [...connections],
                  unmatchedLeftIndices: [...unmatchedLeftIndices],
                  unmatchedRightIndices: [],
                  btreeTrace: {
                    btree: btreeForJoin,
                    predicateLabel: `${rightTable.name}.${indexedEqui.rightColumn} = ${lookupKey ?? "NULL"}`,
                    visitedNodeIds: seekTrace.visitedNodeIds,
                    prunedNodeIds: seekTrace.prunedNodeIds,
                    matchedLeafIds: seekTrace.matchedLeafIds,
                    matchedRowIndices: [],
                  },
                },
                workingTable: buildWorkingTable(joinedTuples, combinedSchemas),
              });
            }
          }
        } else {
          // Full Nested Loop Scan (no index on right join key, or RIGHT/FULL/CROSS join)
          const matchedRightForThisLeft = [];

          rightTable.rows.forEach((rightRow, rIdx) => {
            rowReads += 1;
            comparisons += 1;
            const candidate = mergeTuples(
              leftTuple,
              rightSchema.alias,
              rightTable.name,
              rightRow,
              rIdx
            );
            const isMatch =
              joinClause.type === "CROSS" && !joinClause.on
                ? true
                : evaluatePredicate(joinClause.on, {
                    tuple: candidate,
                    activeSchemas: combinedSchemas,
                  });

            if (isMatch) {
              matchedCountForLeft++;
              matchedRightIndexSet.add(rIdx);
              matchedRightForThisLeft.push(rIdx);
              joinedTuples.push(candidate);
              connections.push({
                leftIdx: lIdx,
                rightIdx: rIdx,
                status: "matched",
              });
            }
          });

          if (matchedCountForLeft > 0) {
            pushStep({
              stage: "JOIN",
              clauseKey: "JOIN",
              isStageSummary: false,
              viewType: "join",
              title: `${joinClause.type} JOIN Scan: left row #${lIdx + 1} scanned ${rightTable.rows.length} '${rightTable.name}' rows -> ${matchedCountForLeft} match(es)`,
              detail: `Without an index seek on '${rightTable.name}', scanned all ${rightTable.rows.length} rows and matched row(s) [${matchedRightForThisLeft.map((i) => `#${i + 1}`).join(", ")}].`,
              joinView: {
                joinType: joinClause.type,
                joinIndex: joinIdx,
                algorithm: "Nested Loop Table Scan",
                conditionLabel,
                leftTable: { label: leftLabel, ...leftDisplayTable },
                rightTable: rightDisplayTable,
                activeLeftIdx: lIdx,
                activeRightIndices: matchedRightForThisLeft,
                probeStatus: "match",
                connections: connections.map((c) => ({
                  ...c,
                  status: c.leftIdx === lIdx ? "active-match" : "matched",
                })),
                unmatchedLeftIndices: [...unmatchedLeftIndices],
                unmatchedRightIndices: [],
              },
              workingTable: buildWorkingTable(
                joinedTuples,
                combinedSchemas,
                (t, idx) =>
                  idx >= joinedTuples.length - matchedCountForLeft
                    ? { status: "matched" }
                    : null
              ),
            });
          } else {
            unmatchedLeftIndices.push(lIdx);
            const keepLeft =
              joinClause.type === "LEFT" || joinClause.type === "FULL";
            if (keepLeft) {
              joinedTuples.push(
                mergeTuples(
                  leftTuple,
                  rightSchema.alias,
                  rightTable.name,
                  null,
                  null,
                  "right"
                )
              );
            }

            pushStep({
              stage: "JOIN",
              clauseKey: "JOIN",
              isStageSummary: false,
              viewType: "join",
              title: `${joinClause.type} JOIN Scan: left row #${lIdx + 1} scanned ${rightTable.rows.length} rows -> ${keepLeft ? "0 matches (NULL-padded)" : "0 matches (Dropped)"}`,
              detail: keepLeft
                ? `Scanned all ${rightTable.rows.length} '${rightTable.name}' rows with no match. ${joinClause.type} JOIN preserves left row #${lIdx + 1} with NULLs.`
                : `Scanned all ${rightTable.rows.length} '${rightTable.name}' rows with no match; left row #${lIdx + 1} is excluded.`,
              joinView: {
                joinType: joinClause.type,
                joinIndex: joinIdx,
                algorithm: "Nested Loop Table Scan",
                conditionLabel,
                leftTable: { label: leftLabel, ...leftDisplayTable },
                rightTable: rightDisplayTable,
                activeLeftIdx: lIdx,
                activeRightIndices: [],
                probeStatus: keepLeft ? "null-right" : "miss",
                connections: [...connections],
                unmatchedLeftIndices: [...unmatchedLeftIndices],
                unmatchedRightIndices: [],
              },
              workingTable: buildWorkingTable(
                joinedTuples,
                combinedSchemas,
                (t, idx) =>
                  keepLeft && idx === joinedTuples.length - 1
                    ? { status: "null-padded" }
                    : null
              ),
            });
          }
        }
      });

      // Handle unmatched right-side rows for RIGHT JOIN and FULL OUTER JOIN
      const unmatchedRightIndices = [];
      rightTable.rows.forEach((rightRow, rIdx) => {
        if (!matchedRightIndexSet.has(rIdx)) {
          unmatchedRightIndices.push(rIdx);
          if (joinClause.type === "RIGHT" || joinClause.type === "FULL") {
            const paddedRightTuple = createNullLeftJoinTuple(
              leftSchemasSnapshot,
              rightSchema.alias,
              rightTable.name,
              rightRow,
              rIdx
            );
            joinedTuples.push(paddedRightTuple);

            pushStep({
              stage: "JOIN",
              clauseKey: "JOIN",
              isStageSummary: false,
              viewType: "join",
              title: `${joinClause.type} JOIN Unmatched Right Row: '${rightTable.name}' row #${rIdx + 1} -> NULL-padded`,
              detail: `'${rightTable.name}' row #${rIdx + 1} never matched any left row. ${joinClause.type} JOIN appends it with NULL left-side columns.`,
              joinView: {
                joinType: joinClause.type,
                joinIndex: joinIdx,
                algorithm: "Outer Right Sweep",
                conditionLabel,
                leftTable: { label: leftLabel, ...leftDisplayTable },
                rightTable: rightDisplayTable,
                activeLeftIdx: null,
                activeRightIndices: [rIdx],
                probeStatus: "null-left",
                connections: [...connections],
                unmatchedLeftIndices,
                unmatchedRightIndices: [...unmatchedRightIndices],
              },
              workingTable: buildWorkingTable(
                joinedTuples,
                combinedSchemas,
                (t, idx) =>
                  idx === joinedTuples.length - 1
                    ? { status: "null-padded" }
                    : null
              ),
            });
          }
        }
      });

      // Emit JOIN completion summary step
      const isLastJoin = joinIdx === ast.joins.length - 1;
      pushStep({
        stage: "JOIN",
        clauseKey: "JOIN",
        isStageSummary: isLastJoin,
        viewType: "join",
        title: `${joinClause.type} JOIN Complete: ${joinedTuples.length} combined row(s) produced`,
        detail: `${connections.length} matched pair(s)${
          joinClause.type === "LEFT" || joinClause.type === "FULL"
            ? `, ${unmatchedLeftIndices.length} NULL-padded left row(s)`
            : ""
        }${
          joinClause.type === "RIGHT" || joinClause.type === "FULL"
            ? `, ${unmatchedRightIndices.length} NULL-padded right row(s)`
            : ""
        }.`,
        joinView: {
          joinType: joinClause.type,
          joinIndex: joinIdx,
          algorithm: btreeForJoin
            ? `Index Nested Loop (${btreeForJoin.indexName})`
            : "Nested Loop Table Scan",
          conditionLabel,
          leftTable: { label: leftLabel, ...leftDisplayTable },
          rightTable: rightDisplayTable,
          activeLeftIdx: null,
          activeRightIndices: [],
          probeStatus: "summary",
          connections: [...connections],
          unmatchedLeftIndices,
          unmatchedRightIndices,
        },
        workingTable: buildWorkingTable(joinedTuples, combinedSchemas),
      });

      activeSchemas.push(rightSchema);
      workingTuples = joinedTuples;
    });
  }

  // ==========================================================================
  // STAGE 3: WHERE (Row-Level Predicate Filtering)
  // ==========================================================================
  if (ast.where) {
    stages.push({
      key: "WHERE",
      label: `${stages.length + 1}. WHERE`,
    });

    const whereLabel = formatExpr(ast.where);

    if (whereSatisfiedByFromIndex) {
      baselineComparisons += fromTable.rows.length;
      pushStep({
        stage: "WHERE",
        clauseKey: "WHERE",
        isStageSummary: true,
        viewType: "filter",
        title: `WHERE Satisfied via Index Pushdown (${whereLabel})`,
        detail: `All ${workingTuples.length} row(s) already satisfy '${whereLabel}' from the B-Tree index seek—0 extra row filter checks needed.`,
        workingTable: buildWorkingTable(workingTuples, activeSchemas, () => ({
          status: "kept",
        })),
      });
    } else {
      planOperations.push({
        type: "Row Filter (WHERE)",
        badge: "FILTER",
        target: whereLabel,
        detail: `Evaluated predicate across ${workingTuples.length} candidate row(s)`,
      });

      baselineComparisons += workingTuples.length;
      const keptTuples = [];
      const rowStatuses = new Array(workingTuples.length).fill("normal");

      workingTuples.forEach((tuple, tIdx) => {
        comparisons += 1;
        const passed = evaluatePredicate(ast.where, {
          tuple,
          activeSchemas,
        });
        rowStatuses[tIdx] = passed ? "kept" : "filtered";
        if (passed) keptTuples.push(tuple);

        pushStep({
          stage: "WHERE",
          clauseKey: "WHERE",
          isStageSummary: false,
          viewType: "filter",
          title: `WHERE Check Row #${tIdx + 1}: ${passed ? "PASS (Kept)" : "FAIL (Filtered Out)"}`,
          detail: `Evaluated '${whereLabel}' on candidate row #${tIdx + 1} -> ${passed ? "TRUE" : "FALSE"}.`,
          workingTable: buildWorkingTable(
            workingTuples,
            activeSchemas,
            (_, idx) => ({
              status:
                idx === tIdx
                  ? passed
                    ? "matched"
                    : "filtered"
                  : idx < tIdx
                  ? rowStatuses[idx]
                  : "normal",
            })
          ),
        });
      });

      const beforeCount = workingTuples.length;
      workingTuples = keptTuples;

      pushStep({
        stage: "WHERE",
        clauseKey: "WHERE",
        isStageSummary: true,
        viewType: "filter",
        title: `WHERE Complete: kept ${workingTuples.length} of ${beforeCount} row(s)`,
        detail: `Filtered out ${beforeCount - workingTuples.length} row(s) failing '${whereLabel}'.`,
        workingTable: buildWorkingTable(workingTuples, activeSchemas, () => ({
          status: "kept",
        })),
      });
    }
  }

  // ==========================================================================
  // STAGE 4 & 5: GROUP BY + Aggregates + HAVING
  // ==========================================================================
  const hasAggregatesInSelect = ast.columns.some((c) => c.kind === "aggregate");
  const isGroupedQuery = ast.groupBy.length > 0 || hasAggregatesInSelect;
  let groupedBuckets = null;

  if (isGroupedQuery) {
    stages.push({
      key: "GROUP_BY",
      label: `${stages.length + 1}. GROUP BY`,
    });

    const aggExpressions = ast.columns.filter((c) => c.kind === "aggregate");
    const groupKeyLabels =
      ast.groupBy.length > 0
        ? ast.groupBy.map((g) => g.label)
        : ["(All Rows)"];

    planOperations.push({
      type: "Hash Aggregate (GROUP BY)",
      badge: "GROUP",
      target: groupKeyLabels.join(", "),
      detail: `Partitions ${workingTuples.length} row(s) into group buckets and computes aggregates`,
    });

    const bucketMap = new Map();

    const snapshotBuckets = (activeKey = null, statusOverride = null) =>
      Array.from(bucketMap.values()).map((b) => {
        const aggs = aggExpressions.map((agg) => ({
          label: agg.alias || agg.label,
          exprLabel: agg.label,
          value: computeAggregate(agg, b.tuples, activeSchemas),
        }));
        // Always show COUNT(*) even if not in SELECT so bucket size is clear
        if (!aggExpressions.some((a) => a.fn === "COUNT" && a.arg.kind === "star")) {
          aggs.unshift({
            label: "rows",
            exprLabel: "COUNT(*)",
            value: b.tuples.length,
          });
        }
        return {
          mapKey: b.mapKey,
          keyLabel: b.keyLabel,
          keyValues: b.keyValues,
          rowCount: b.tuples.length,
          memberTable: buildWorkingTable(b.tuples, activeSchemas),
          aggregates: aggs,
          status:
            statusOverride?.(b) ||
            (b.mapKey === activeKey ? "active" : "building"),
        };
      });

    const buildGroupSummaryTable = (bucketsList) => {
      const cols = [
        ...(ast.groupBy.length > 0 ? groupKeyLabels : []),
        ...aggExpressions.map((a) => a.outputName),
      ];
      const rows = bucketsList.map((b) => {
        const cells = {};
        if (ast.groupBy.length > 0) {
          groupKeyLabels.forEach((lbl, i) => {
            cells[lbl] = b.keyValues[i];
          });
        }
        aggExpressions.forEach((agg) => {
          cells[agg.outputName] = computeAggregate(
            agg,
            bucketMap.get(b.mapKey).tuples,
            activeSchemas
          );
        });
        return {
          id: b.mapKey,
          cells,
          status:
            b.status === "filtered"
              ? "filtered"
              : b.status === "active"
              ? "matched"
              : "normal",
        };
      });
      return { columns: cols, rows };
    };

    if (workingTuples.length === 0 && ast.groupBy.length === 0) {
      // Implicit single aggregate group over 0 rows (e.g. SELECT COUNT(*) FROM ... WHERE 1=0)
      bucketMap.set("__all__", {
        mapKey: "__all__",
        keyLabel: "All Rows",
        keyValues: [],
        tuples: [],
      });
    }

    workingTuples.forEach((tuple, tIdx) => {
      comparisons += 1;
      baselineComparisons += 1;

      const keyValues = ast.groupBy.map((g) =>
        resolveColumnInTuple(tuple, g.table, g.column, activeSchemas)
      );
      const mapKey =
        ast.groupBy.length > 0
          ? keyValues.map((v) => `${typeof v}:${String(v)}`).join("|")
          : "__all__";
      const keyLabel =
        ast.groupBy.length > 0
          ? ast.groupBy
              .map(
                (g, i) =>
                  `${g.column} = ${
                    keyValues[i] === null ? "NULL" : `'${keyValues[i]}'`
                  }`
              )
              .join(", ")
          : "All Filtered Rows";

      const isNewBucket = !bucketMap.has(mapKey);
      if (isNewBucket) {
        bucketMap.set(mapKey, {
          mapKey,
          keyLabel,
          keyValues,
          tuples: [],
        });
      }
      bucketMap.get(mapKey).tuples.push(tuple);

      const currentBuckets = snapshotBuckets(mapKey);
      pushStep({
        stage: "GROUP_BY",
        clauseKey: ast.clauseRanges.GROUP_BY ? "GROUP_BY" : "SELECT",
        isStageSummary: false,
        viewType: "group",
        title: isNewBucket
          ? `GROUP BY: Create bucket [${keyLabel}] with row #${tIdx + 1}`
          : `GROUP BY: Add row #${tIdx + 1} to bucket [${keyLabel}] (${bucketMap.get(mapKey).tuples.length} rows)`,
        detail: `Hashed group key (${keyLabel}) and updated running aggregate accumulators.`,
        groupView: {
          groupKeys: groupKeyLabels,
          buckets: currentBuckets,
          activeBucketKey: mapKey,
        },
        workingTable: buildGroupSummaryTable(currentBuckets),
      });
    });

    const completedBuckets = snapshotBuckets(null, () => "kept");
    pushStep({
      stage: "GROUP_BY",
      clauseKey: ast.clauseRanges.GROUP_BY ? "GROUP_BY" : "SELECT",
      isStageSummary: true,
      viewType: "group",
      title: `GROUP BY Complete: formed ${bucketMap.size} group bucket(s)`,
      detail: `Collapsed ${workingTuples.length} input row(s) into ${bucketMap.size} aggregated group(s).`,
      groupView: {
        groupKeys: groupKeyLabels,
        buckets: completedBuckets,
        activeBucketKey: null,
      },
      workingTable: buildGroupSummaryTable(completedBuckets),
    });

    groupedBuckets = Array.from(bucketMap.values());

    // ---- STAGE 5: HAVING ----
    if (ast.having) {
      stages.push({
        key: "HAVING",
        label: `${stages.length + 1}. HAVING`,
      });

      const havingLabel = formatExpr(ast.having);
      planOperations.push({
        type: "Group Filter (HAVING)",
        badge: "HAVING",
        target: havingLabel,
        detail: `Evaluates aggregate predicate across ${groupedBuckets.length} group bucket(s)`,
      });

      const bucketDecisions = new Map();
      const survivingBuckets = [];

      groupedBuckets.forEach((bucket) => {
        comparisons += 1;
        baselineComparisons += 1;

        // Precompute projected aliases for alias-aware HAVING expressions
        const projectedAliases = {};
        for (const col of ast.columns) {
          if (col.alias) {
            if (col.kind === "aggregate") {
              projectedAliases[col.alias] = computeAggregate(
                col,
                bucket.tuples,
                activeSchemas
              );
            } else if (col.kind === "column" && bucket.tuples[0]) {
              projectedAliases[col.alias] = resolveColumnInTuple(
                bucket.tuples[0],
                col.table,
                col.column,
                activeSchemas
              );
            }
          }
        }

        const passed = evaluatePredicate(ast.having, {
          tuple: bucket.tuples[0] || null,
          groupTuples: bucket.tuples,
          activeSchemas,
          projectedRow: projectedAliases,
        });

        bucketDecisions.set(bucket.mapKey, passed ? "kept" : "filtered");
        if (passed) survivingBuckets.push(bucket);

        const havingBucketsView = snapshotBuckets(bucket.mapKey, (b) => {
          if (b.mapKey === bucket.mapKey) return passed ? "active" : "filtered";
          return bucketDecisions.get(b.mapKey) || "building";
        });

        pushStep({
          stage: "HAVING",
          clauseKey: "HAVING",
          isStageSummary: false,
          viewType: "group",
          title: `HAVING Check [${bucket.keyLabel}]: ${passed ? "PASS (Kept)" : "FAIL (Filtered Out)"}`,
          detail: `Evaluated '${havingLabel}' on bucket [${bucket.keyLabel}] -> ${passed ? "TRUE" : "FALSE"}.`,
          groupView: {
            groupKeys: groupKeyLabels,
            buckets: havingBucketsView,
            activeBucketKey: bucket.mapKey,
          },
          workingTable: buildGroupSummaryTable(havingBucketsView),
        });
      });

      const beforeGroups = groupedBuckets.length;
      groupedBuckets = survivingBuckets;

      // Rebuild bucketMap to only surviving buckets for clean summary
      const finalHavingView = snapshotBuckets(null, (b) =>
        bucketDecisions.get(b.mapKey)
      ).filter((b) => b.status === "kept");

      pushStep({
        stage: "HAVING",
        clauseKey: "HAVING",
        isStageSummary: true,
        viewType: "group",
        title: `HAVING Complete: kept ${groupedBuckets.length} of ${beforeGroups} group(s)`,
        detail: `Retained groups satisfying '${havingLabel}'.`,
        groupView: {
          groupKeys: groupKeyLabels,
          buckets: finalHavingView,
          activeBucketKey: null,
        },
        workingTable: buildGroupSummaryTable(finalHavingView),
      });
    }
  } else if (ast.having) {
    throw new SQLExecutionError(
      "HAVING requires GROUP BY or an aggregate function in SELECT."
    );
  }

  // ==========================================================================
  // STAGE 6: SELECT (Column Projection & DISTINCT)
  // ==========================================================================
  stages.push({
    key: "SELECT",
    label: `${stages.length + 1}. SELECT`,
  });

  // Expand wildcards (`*` or `table.*`) against activeSchemas
  const expandedColumns = [];
  const multiTable = activeSchemas.length > 1;

  for (const col of ast.columns) {
    if (col.kind === "wildcard") {
      if (isGroupedQuery) {
        throw new SQLExecutionError(
          "SELECT * cannot be used with GROUP BY; list grouped columns and aggregates explicitly."
        );
      }
      const targetSchemas = col.table
        ? activeSchemas.filter(
            (s) =>
              s.alias?.toLowerCase() === col.table.toLowerCase() ||
              s.tableName.toLowerCase() === col.table.toLowerCase()
          )
        : activeSchemas;

      if (targetSchemas.length === 0) {
        throw new SQLExecutionError(`Unknown table '${col.table}' in SELECT.`);
      }

      for (const s of targetSchemas) {
        for (const c of s.columns) {
          const outName =
            multiTable && !col.table
              ? `${s.alias || s.tableName}.${c.name}`
              : c.name;
          expandedColumns.push({
            kind: "column",
            table: s.alias || s.tableName,
            column: c.name,
            outputName: outName,
          });
        }
      }
    } else {
      expandedColumns.push(col);
    }
  }

  // Ensure output column names are unique
  const usedNames = new Map();
  const outputColumnNames = expandedColumns.map((c) => {
    let base = c.outputName;
    const count = usedNames.get(base) || 0;
    usedNames.set(base, count + 1);
    if (count > 0 && c.table) {
      base = `${c.table}_${base}`;
    } else if (count > 0) {
      base = `${base}_${count + 1}`;
    }
    return base;
  });

  let projectedEntries = [];

  if (isGroupedQuery) {
    projectedEntries = (groupedBuckets || []).map((bucket) => {
      const cells = {};
      expandedColumns.forEach((col, cIdx) => {
        const outKey = outputColumnNames[cIdx];
        if (col.kind === "aggregate") {
          cells[outKey] = computeAggregate(col, bucket.tuples, activeSchemas);
        } else if (col.kind === "column") {
          cells[outKey] = bucket.tuples[0]
            ? resolveColumnInTuple(
                bucket.tuples[0],
                col.table,
                col.column,
                activeSchemas
              )
            : null;
        }
      });
      return {
        id: bucket.mapKey,
        cells,
        tuple: bucket.tuples[0] || null,
        groupTuples: bucket.tuples,
        status: "normal",
      };
    });
  } else {
    projectedEntries = workingTuples.map((tuple) => {
      const cells = {};
      expandedColumns.forEach((col, cIdx) => {
        const outKey = outputColumnNames[cIdx];
        cells[outKey] = resolveColumnInTuple(
          tuple,
          col.table,
          col.column,
          activeSchemas
        );
      });
      return {
        id: tuple.id,
        cells,
        tuple,
        groupTuples: null,
        status: tuple.nullPaddedSide ? "null-padded" : "normal",
      };
    });
  }

  if (ast.distinct) {
    const seen = new Set();
    projectedEntries = projectedEntries.filter((entry) => {
      const sig = outputColumnNames
        .map((k) => `${typeof entry.cells[k]}:${String(entry.cells[k])}`)
        .join("|");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }

  planOperations.push({
    type: `Projection (SELECT${ast.distinct ? " DISTINCT" : ""})`,
    badge: "SELECT",
    target: outputColumnNames.join(", "),
    detail: `Projected ${outputColumnNames.length} column(s) across ${projectedEntries.length} row(s)`,
  });

  pushStep({
    stage: "SELECT",
    clauseKey: "SELECT",
    isStageSummary: true,
    viewType: "project",
    title: `SELECT${ast.distinct ? " DISTINCT" : ""}: projected ${outputColumnNames.length} column(s) (${projectedEntries.length} row(s))`,
    detail: `Shaped intermediate tuples into final columns [${outputColumnNames.join(", ")}]. Notice SELECT runs AFTER JOIN, WHERE, GROUP BY, and HAVING!`,
    workingTable: {
      columns: outputColumnNames,
      rows: projectedEntries.map((e) => ({
        id: e.id,
        cells: e.cells,
        status: e.status,
      })),
    },
  });

  // ==========================================================================
  // STAGE 7: ORDER BY & LIMIT
  // ==========================================================================
  if (ast.orderBy.length > 0 || ast.limit !== null) {
    stages.push({
      key: "ORDER_BY",
      label: `${stages.length + 1}. ${
        ast.orderBy.length > 0 && ast.limit !== null
          ? "ORDER BY / LIMIT"
          : ast.orderBy.length > 0
          ? "ORDER BY"
          : "LIMIT"
      }`,
    });

    if (ast.orderBy.length > 0) {
      const sortChecks = Math.max(
        0,
        Math.ceil(projectedEntries.length * Math.log2(Math.max(2, projectedEntries.length)))
      );
      comparisons += sortChecks;
      baselineComparisons += sortChecks;

      projectedEntries.sort((a, b) => {
        for (const item of ast.orderBy) {
          const valA = evaluateOperand(item.expr, {
            tuple: a.tuple,
            groupTuples: a.groupTuples,
            activeSchemas,
            projectedRow: a.cells,
          });
          const valB = evaluateOperand(item.expr, {
            tuple: b.tuple,
            groupTuples: b.groupTuples,
            activeSchemas,
            projectedRow: b.cells,
          });
          if (valA === valB) continue;
          if (valA === null || valA === undefined) return 1;
          if (valB === null || valB === undefined) return -1;
          const cmp =
            typeof valA === "number" && typeof valB === "number"
              ? valA - valB
              : String(valA).localeCompare(String(valB));
          return item.direction === "DESC" ? -cmp : cmp;
        }
        return 0;
      });
    }

    const preLimitCount = projectedEntries.length;
    if (ast.limit !== null) {
      projectedEntries = projectedEntries.slice(0, ast.limit);
    }

    const orderDesc = ast.orderBy
      .map((o) => `${o.expr.label} ${o.direction}`)
      .join(", ");

    planOperations.push({
      type: ast.orderBy.length > 0 ? "Sort & Limit" : "Limit",
      badge: "SORT",
      target:
        [orderDesc, ast.limit !== null ? `LIMIT ${ast.limit}` : ""]
          .filter(Boolean)
          .join(" · "),
      detail: `Ordered output${
        ast.limit !== null
          ? ` and truncated ${preLimitCount} -> ${projectedEntries.length} row(s)`
          : ""
      }`,
    });

    pushStep({
      stage: "ORDER_BY",
      clauseKey: ast.clauseRanges.ORDER_BY ? "ORDER_BY" : "LIMIT",
      isStageSummary: true,
      viewType: "sort",
      title: `${
        ast.orderBy.length > 0 ? `ORDER BY ${orderDesc}` : ""
      }${
        ast.orderBy.length > 0 && ast.limit !== null ? " · " : ""
      }${
        ast.limit !== null ? `LIMIT ${ast.limit}` : ""
      } (${projectedEntries.length} final row(s))`,
      detail:
        ast.orderBy.length > 0
          ? `Sorted result rows by ${orderDesc}${
              ast.limit !== null ? ` and took top ${ast.limit} row(s)` : ""
            }.`
          : `Returned first ${projectedEntries.length} row(s).`,
      workingTable: {
        columns: outputColumnNames,
        rows: projectedEntries.map((e) => ({
          id: e.id,
          cells: e.cells,
          status: e.status,
        })),
      },
    });
  }

  const actualTotal = rowReads + indexHops + comparisons;
  const baselineTotal = baselineRowReads + baselineComparisons;
  const savingsPct =
    baselineTotal > 0 && actualTotal < baselineTotal
      ? Math.round(((baselineTotal - actualTotal) / baselineTotal) * 100)
      : 0;

  return {
    ast,
    stages,
    steps,
    plan: {
      operations: planOperations,
      usedIndexes: Array.from(usedIndexes),
      actualCost: {
        rowReads,
        indexHops,
        comparisons,
        totalOps: actualTotal,
      },
      noIndexBaselineCost: {
        rowReads: baselineRowReads,
        indexHops: 0,
        comparisons: baselineComparisons,
        totalOps: baselineTotal,
      },
      savingsPct,
    },
    finalResult: {
      columns: outputColumnNames,
      rows: projectedEntries.map((e) => e.cells),
    },
  };
}
