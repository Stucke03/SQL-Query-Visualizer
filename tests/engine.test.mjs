import test from "node:test";
import assert from "node:assert/strict";
import { cloneDataset, QUERY_PRESETS } from "../src/datasets.js";
import { buildBTreeIndex, traceBTreeSeek } from "../src/btree.js";
import { parseSQL, rewriteFirstJoinType } from "../src/sqlParser.js";
import { executeAndTraceSQL } from "../src/queryEngine.js";

function defaultActiveIndexes(ds) {
  return ds.defaultIndexes.map((idx) => `${idx.table}.${idx.column}`);
}

test("B-Tree builder constructs multi-level tree and prunes branches on point and range seeks", () => {
  const ds = cloneDataset("ecommerce");
  const orders = ds.tables.orders;
  const btree = buildBTreeIndex("orders", "amount", orders.rows);

  assert.ok(btree.levels.length >= 2, "Expected multi-level B-Tree");
  assert.equal(btree.nullRowIndices.length, 0);

  // Range seek: amount >= 260 -> matches 260 (106) and 320 (101, 104) = 3 rows
  const rangeTrace = traceBTreeSeek(btree, { op: ">=", value: 260 });
  assert.equal(rangeTrace.matchedRowIndices.length, 3);
  assert.ok(rangeTrace.prunedNodeIds.length > 0, "Expected lower leaves to be pruned");

  // Point seek on customer_id = 1 -> matches orders 101 and 103
  const custTree = buildBTreeIndex("orders", "customer_id", orders.rows);
  assert.deepEqual(custTree.nullRowIndices, [7]); // order #108 has customer_id = null
  const pointTrace = traceBTreeSeek(custTree, { op: "=", value: 1 });
  assert.equal(pointTrace.matchedRowIndices.length, 2);
});

test("INNER, LEFT, RIGHT, and FULL OUTER JOIN produce accurate SQL semantics including NULL rows", () => {
  const ds = cloneDataset("ecommerce");
  const idx = defaultActiveIndexes(ds);

  const innerRes = executeAndTraceSQL(
    "SELECT customers.name, orders.id AS oid FROM customers INNER JOIN orders ON customers.id = orders.customer_id",
    ds,
    idx
  );
  // 7 orders have non-null customer_id matching customers 1,2,3,5
  assert.equal(innerRes.finalResult.rows.length, 7);
  assert.ok(innerRes.plan.usedIndexes.includes("idx_orders_customer_id"));
  assert.ok(innerRes.plan.savingsPct > 0);

  // LEFT JOIN keeps Liam (#4) and Elena (#6) with oid = null -> 7 + 2 = 9 rows
  const leftRes = executeAndTraceSQL(
    "SELECT customers.name, orders.id AS oid FROM customers LEFT JOIN orders ON customers.id = orders.customer_id",
    ds,
    idx
  );
  assert.equal(leftRes.finalResult.rows.length, 9);
  const nullLeftRows = leftRes.finalResult.rows.filter((r) => r.oid === null);
  assert.equal(nullLeftRows.length, 2);

  // RIGHT JOIN keeps guest order #108 (customer_id IS NULL) -> 7 + 1 = 8 rows
  const rightRes = executeAndTraceSQL(
    "SELECT customers.name, orders.id AS oid FROM customers RIGHT JOIN orders ON customers.id = orders.customer_id",
    ds,
    idx
  );
  assert.equal(rightRes.finalResult.rows.length, 8);
  assert.equal(
    rightRes.finalResult.rows.filter((r) => r.name === null).length,
    1
  );

  // FULL OUTER JOIN keeps both 2 unmatched customers and 1 guest order -> 7 + 2 + 1 = 10 rows
  const fullRes = executeAndTraceSQL(
    "SELECT customers.name, orders.id AS oid FROM customers FULL OUTER JOIN orders ON customers.id = orders.customer_id",
    ds,
    idx
  );
  assert.equal(fullRes.finalResult.rows.length, 10);
});

test("GROUP BY + COUNT(col) vs COUNT(*) + HAVING + ORDER BY work accurately", () => {
  const ds = cloneDataset("engineering");
  const idx = defaultActiveIndexes(ds);

  // Quantum Lab has 0 employees; COUNT(employees.id) must be 0, not 1!
  const res = executeAndTraceSQL(
    `SELECT departments.dept_name, COUNT(employees.id) AS headcount, COUNT(*) AS tuple_rows
     FROM departments
     LEFT JOIN employees ON departments.id = employees.dept_id
     GROUP BY departments.dept_name
     ORDER BY headcount ASC`,
    ds,
    idx
  );
  assert.equal(res.finalResult.rows.length, 5);
  assert.equal(res.finalResult.rows[0].dept_name, "Quantum Lab");
  assert.equal(res.finalResult.rows[0].headcount, 0);
  assert.equal(res.finalResult.rows[0].tuple_rows, 1);
});

test("Toggling index off increases cost and switches from Index Seek to Sequential Scan", () => {
  const ds = cloneDataset("ecommerce");
  const sql = "SELECT id, amount FROM orders WHERE amount >= 260 ORDER BY id ASC";

  const withIdx = executeAndTraceSQL(sql, ds, ["orders.amount"]);
  const withoutIdx = executeAndTraceSQL(sql, ds, []);

  assert.deepEqual(withIdx.finalResult.rows, withoutIdx.finalResult.rows);
  assert.equal(withIdx.finalResult.rows.length, 3);
  assert.ok(withIdx.plan.usedIndexes.includes("idx_orders_amount"));
  assert.equal(withoutIdx.plan.usedIndexes.length, 0);
  assert.ok(withIdx.plan.actualCost.rowReads < withoutIdx.plan.actualCost.rowReads);
});

test("All 8 guided presets parse, trace, and produce non-empty steps and results", () => {
  for (const preset of QUERY_PRESETS) {
    const ds = cloneDataset(preset.dataset);
    const idx = defaultActiveIndexes(ds);
    const trace = executeAndTraceSQL(preset.sql, ds, idx);
    assert.ok(trace.steps.length > 0, `Preset ${preset.id} produced 0 steps`);
    assert.ok(
      trace.finalResult.rows.length > 0,
      `Preset ${preset.id} produced 0 result rows`
    );
  }
});

test("rewriteFirstJoinType cleanly switches JOIN keywords", () => {
  const sql =
    "SELECT customers.name, orders.amount FROM customers INNER JOIN orders ON customers.id = orders.customer_id WHERE orders.amount > 100";
  const leftSql = rewriteFirstJoinType(sql, "LEFT JOIN");
  assert.match(leftSql, /LEFT JOIN orders ON/);
  const parsed = parseSQL(leftSql);
  assert.equal(parsed.joins[0].type, "LEFT");
});
