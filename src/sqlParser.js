// ============================================================================
// Client-Side SQL Tokenizer, Recursive-Descent Parser & Clause Locator
// Supports SELECT, DISTINCT, aggregates, aliases, FROM, INNER/LEFT/RIGHT/FULL/
// CROSS JOIN, WHERE, GROUP BY, HAVING, ORDER BY, and LIMIT.
// ============================================================================

const KEYWORDS = new Set([
  "SELECT",
  "DISTINCT",
  "FROM",
  "WHERE",
  "GROUP",
  "BY",
  "HAVING",
  "ORDER",
  "ASC",
  "DESC",
  "LIMIT",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "OUTER",
  "CROSS",
  "ON",
  "AS",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "BETWEEN",
  "LIKE",
  "TRUE",
  "FALSE",
]);

const AGGREGATES = new Set(["COUNT", "SUM", "AVG", "MIN", "MAX"]);

export class SQLSyntaxError extends Error {
  constructor(message, position = 0) {
    super(message);
    this.name = "SQLSyntaxError";
    this.position = position;
  }
}

export function tokenizeSQL(sql) {
  const tokens = [];
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Single-line comment --
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < len && sql[i] !== "\n") i++;
      continue;
    }

    // Block comment /* ... */
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i += 2;
      continue;
    }

    const start = i;

    // String literal '...'
    if (ch === "'") {
      i++;
      let value = "";
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          value += "'";
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        value += sql[i++];
      }
      tokens.push({ type: "STRING", value, start, end: i });
      continue;
    }

    // Quoted identifier "..." or `...`
    if (ch === '"' || ch === "`") {
      const quote = ch;
      i++;
      let value = "";
      while (i < len && sql[i] !== quote) {
        value += sql[i++];
      }
      i++;
      tokens.push({ type: "IDENT", value, start, end: i });
      continue;
    }

    // Number literal
    if (
      /[0-9]/.test(ch) ||
      (ch === "-" &&
        /[0-9]/.test(sql[i + 1] || "") &&
        (tokens.length === 0 ||
          ["OP", "COMMA", "LPAREN", "KEYWORD"].includes(
            tokens[tokens.length - 1].type
          )))
    ) {
      let numStr = sql[i++];
      while (i < len && /[0-9.]/.test(sql[i])) {
        numStr += sql[i++];
      }
      const parsed = Number(numStr);
      if (Number.isNaN(parsed)) {
        throw new SQLSyntaxError(`Invalid number '${numStr}'`, start);
      }
      tokens.push({ type: "NUMBER", value: parsed, raw: numStr, start, end: i });
      continue;
    }

    // Multi-char operators
    const two = sql.slice(i, i + 2);
    if (["<=", ">=", "!=", "<>"].includes(two)) {
      tokens.push({
        type: "OP",
        value: two === "<>" ? "!=" : two,
        start,
        end: i + 2,
      });
      i += 2;
      continue;
    }

    // Single-char operators & punctuation
    if (["=", "<", ">"].includes(ch)) {
      tokens.push({ type: "OP", value: ch, start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === "*") {
      tokens.push({ type: "STAR", value: "*", start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "COMMA", value: ",", start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ".") {
      tokens.push({ type: "DOT", value: ".", start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "LPAREN", value: "(", start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "RPAREN", value: ")", start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ";") {
      tokens.push({ type: "SEMI", value: ";", start, end: i + 1 });
      i++;
      continue;
    }

    // Identifier or Keyword
    if (/[A-Za-z_]/.test(ch)) {
      let ident = "";
      while (i < len && /[A-Za-z0-9_]/.test(sql[i])) {
        ident += sql[i++];
      }
      const upper = ident.toUpperCase();
      if (KEYWORDS.has(upper)) {
        tokens.push({
          type: "KEYWORD",
          value: upper,
          raw: ident,
          start,
          end: i,
        });
      } else {
        tokens.push({ type: "IDENT", value: ident, upper, start, end: i });
      }
      continue;
    }

    throw new SQLSyntaxError(`Unexpected character '${ch}'`, start);
  }

  return tokens;
}

export function parseSQL(sql) {
  const trimmed = (sql || "").trim();
  if (!trimmed) {
    throw new SQLSyntaxError("Enter a SQL SELECT query to visualize.");
  }

  const tokens = tokenizeSQL(sql);
  let pos = 0;

  function peek(offset = 0) {
    return tokens[pos + offset] || null;
  }

  function consume() {
    return tokens[pos++] || null;
  }

  function isKeyword(word, offset = 0) {
    const tok = peek(offset);
    return tok !== null && tok.type === "KEYWORD" && tok.value === word;
  }

  function expectKeyword(word) {
    const tok = peek();
    if (!tok || tok.type !== "KEYWORD" || tok.value !== word) {
      throw new SQLSyntaxError(
        `Expected '${word}'${tok ? ` near '${tok.raw || tok.value}'` : " at end of query"}`,
        tok ? tok.start : sql.length
      );
    }
    return consume();
  }

  function expectType(type, label = type) {
    const tok = peek();
    if (!tok || tok.type !== type) {
      throw new SQLSyntaxError(
        `Expected ${label}${tok ? ` near '${tok.raw || tok.value}'` : " at end of query"}`,
        tok ? tok.start : sql.length
      );
    }
    return consume();
  }

  function parseColumnRef() {
    const first = expectType("IDENT", "column or table name");
    if (peek()?.type === "DOT") {
      consume();
      if (peek()?.type === "STAR") {
        const star = consume();
        return {
          kind: "wildcard",
          table: first.value,
          label: `${first.value}.*`,
          end: star.end,
        };
      }
      const col = expectType("IDENT", "column name");
      return {
        kind: "column",
        table: first.value,
        column: col.value,
        label: `${first.value}.${col.value}`,
        end: col.end,
      };
    }
    return {
      kind: "column",
      table: null,
      column: first.value,
      label: first.value,
      end: first.end,
    };
  }

  function parseAggregateOrColumn() {
    const tok = peek();
    if (
      tok &&
      tok.type === "IDENT" &&
      AGGREGATES.has(tok.upper) &&
      peek(1)?.type === "LPAREN"
    ) {
      const fnTok = consume();
      const fn = fnTok.upper;
      consume(); // (
      let distinct = false;
      if (isKeyword("DISTINCT")) {
        distinct = true;
        consume();
      }
      let arg = null;
      if (peek()?.type === "STAR") {
        consume();
        arg = { kind: "star", label: "*" };
      } else {
        arg = parseColumnRef();
      }
      const closeTok = expectType("RPAREN", "')'");
      const label = `${fn}(${distinct ? "DISTINCT " : ""}${arg.label})`;
      return {
        kind: "aggregate",
        fn,
        distinct,
        arg,
        label,
        end: closeTok.end,
      };
    }

    if (tok?.type === "STAR") {
      const s = consume();
      return { kind: "wildcard", table: null, label: "*", end: s.end };
    }

    return parseColumnRef();
  }

  function parseOptionalAlias() {
    if (isKeyword("AS")) {
      consume();
      const aliasTok = expectType("IDENT", "alias name");
      return { alias: aliasTok.value, end: aliasTok.end };
    }
    const next = peek();
    if (next && next.type === "IDENT") {
      consume();
      return { alias: next.value, end: next.end };
    }
    return { alias: null, end: null };
  }

  // Expression parser for ON, WHERE, and HAVING
  function parseOrExpr() {
    let left = parseAndExpr();
    while (isKeyword("OR")) {
      consume();
      const right = parseAndExpr();
      left = { kind: "logical", op: "OR", left, right };
    }
    return left;
  }

  function parseAndExpr() {
    let left = parseNotExpr();
    while (isKeyword("AND")) {
      consume();
      const right = parseNotExpr();
      left = { kind: "logical", op: "AND", left, right };
    }
    return left;
  }

  function parseNotExpr() {
    if (isKeyword("NOT")) {
      consume();
      return { kind: "not", expr: parseNotExpr() };
    }
    return parseComparison();
  }

  function parsePrimaryOperand() {
    const tok = peek();
    if (!tok) {
      throw new SQLSyntaxError("Expected value or column in expression", sql.length);
    }
    if (tok.type === "LPAREN") {
      consume();
      const inner = parseOrExpr();
      expectType("RPAREN", "')'");
      return inner;
    }
    if (tok.type === "STRING") {
      consume();
      return { kind: "literal", value: tok.value, raw: `'${tok.value}'` };
    }
    if (tok.type === "NUMBER") {
      consume();
      return { kind: "literal", value: tok.value, raw: String(tok.value) };
    }
    if (isKeyword("NULL")) {
      consume();
      return { kind: "literal", value: null, raw: "NULL" };
    }
    if (isKeyword("TRUE")) {
      consume();
      return { kind: "literal", value: true, raw: "TRUE" };
    }
    if (isKeyword("FALSE")) {
      consume();
      return { kind: "literal", value: false, raw: "FALSE" };
    }
    if (tok.type === "IDENT") {
      return parseAggregateOrColumn();
    }
    throw new SQLSyntaxError(
      `Unexpected '${tok.raw || tok.value}' in expression`,
      tok.start
    );
  }

  function parseComparison() {
    const left = parsePrimaryOperand();

    // If left was a parenthesized logical expression, return directly unless compared
    if (isKeyword("IS")) {
      consume();
      let negated = false;
      if (isKeyword("NOT")) {
        negated = true;
        consume();
      }
      expectKeyword("NULL");
      return {
        kind: "is_null",
        negated,
        expr: left,
      };
    }

    let negatedOp = false;
    if (isKeyword("NOT")) {
      negatedOp = true;
      consume();
    }

    if (isKeyword("IN")) {
      consume();
      expectType("LPAREN", "'('");
      const values = [];
      values.push(parsePrimaryOperand());
      while (peek()?.type === "COMMA") {
        consume();
        values.push(parsePrimaryOperand());
      }
      expectType("RPAREN", "')'");
      return {
        kind: "in",
        negated: negatedOp,
        left,
        values,
      };
    }

    if (isKeyword("BETWEEN")) {
      consume();
      const low = parsePrimaryOperand();
      expectKeyword("AND");
      const high = parsePrimaryOperand();
      return {
        kind: "between",
        negated: negatedOp,
        left,
        low,
        high,
      };
    }

    if (isKeyword("LIKE")) {
      consume();
      const pattern = parsePrimaryOperand();
      return {
        kind: "like",
        negated: negatedOp,
        left,
        pattern,
      };
    }

    if (peek()?.type === "OP") {
      const opTok = consume();
      const right = parsePrimaryOperand();
      return {
        kind: "binary",
        op: opTok.value,
        left,
        right,
      };
    }

    return left;
  }

  // ---- Top-level SELECT statement ----
  const clauseRanges = {};
  const selectStartTok = expectKeyword("SELECT");
  let distinct = false;
  if (isKeyword("DISTINCT")) {
    distinct = true;
    consume();
  }

  const columns = [];
  do {
    const expr = parseAggregateOrColumn();
    const { alias, end } = parseOptionalAlias();
    columns.push({
      ...expr,
      alias,
      outputName: alias || (expr.kind === "column" ? expr.column : expr.label),
      end: end || expr.end,
    });
    if (peek()?.type === "COMMA") {
      consume();
    } else {
      break;
    }
  } while (true);

  clauseRanges.SELECT = {
    start: selectStartTok.start,
    end: columns[columns.length - 1].end,
  };

  // ---- FROM ----
  const fromStartTok = expectKeyword("FROM");
  const fromTableTok = expectType("IDENT", "table name after FROM");
  const fromAliasInfo = parseOptionalAlias();
  const from = {
    table: fromTableTok.value,
    alias: fromAliasInfo.alias,
  };
  clauseRanges.FROM = {
    start: fromStartTok.start,
    end: fromAliasInfo.end || fromTableTok.end,
  };

  // ---- JOINs ----
  const joins = [];
  let joinRangeStart = null;
  let joinRangeEnd = null;

  while (true) {
    let joinType = null;
    const jStartTok = peek();

    if (isKeyword("JOIN")) {
      consume();
      joinType = "INNER";
    } else if (isKeyword("INNER")) {
      consume();
      expectKeyword("JOIN");
      joinType = "INNER";
    } else if (isKeyword("LEFT")) {
      consume();
      if (isKeyword("OUTER")) consume();
      expectKeyword("JOIN");
      joinType = "LEFT";
    } else if (isKeyword("RIGHT")) {
      consume();
      if (isKeyword("OUTER")) consume();
      expectKeyword("JOIN");
      joinType = "RIGHT";
    } else if (isKeyword("FULL")) {
      consume();
      if (isKeyword("OUTER")) consume();
      expectKeyword("JOIN");
      joinType = "FULL";
    } else if (isKeyword("CROSS")) {
      consume();
      expectKeyword("JOIN");
      joinType = "CROSS";
    } else {
      break;
    }

    if (joinRangeStart === null) joinRangeStart = jStartTok.start;

    const joinTableTok = expectType("IDENT", "table name after JOIN");
    const joinAliasInfo = parseOptionalAlias();
    let on = null;
    if (joinType !== "CROSS") {
      expectKeyword("ON");
      on = parseOrExpr();
    } else if (isKeyword("ON")) {
      consume();
      on = parseOrExpr();
    }

    const lastConsumed = tokens[pos - 1];
    joinRangeEnd = lastConsumed.end;

    joins.push({
      type: joinType,
      table: joinTableTok.value,
      alias: joinAliasInfo.alias,
      on,
      start: jStartTok.start,
      end: lastConsumed.end,
    });
  }

  if (joinRangeStart !== null) {
    clauseRanges.JOIN = { start: joinRangeStart, end: joinRangeEnd };
  }

  // ---- WHERE ----
  let where = null;
  if (isKeyword("WHERE")) {
    const wTok = consume();
    where = parseOrExpr();
    clauseRanges.WHERE = { start: wTok.start, end: tokens[pos - 1].end };
  }

  // ---- GROUP BY ----
  let groupBy = [];
  if (isKeyword("GROUP")) {
    const gTok = consume();
    expectKeyword("BY");
    groupBy.push(parseColumnRef());
    while (peek()?.type === "COMMA") {
      consume();
      groupBy.push(parseColumnRef());
    }
    clauseRanges.GROUP_BY = { start: gTok.start, end: tokens[pos - 1].end };
  }

  // ---- HAVING ----
  let having = null;
  if (isKeyword("HAVING")) {
    const hTok = consume();
    having = parseOrExpr();
    clauseRanges.HAVING = { start: hTok.start, end: tokens[pos - 1].end };
  }

  // ---- ORDER BY ----
  let orderBy = [];
  if (isKeyword("ORDER")) {
    const oTok = consume();
    expectKeyword("BY");
    do {
      const expr = parseAggregateOrColumn();
      let direction = "ASC";
      if (isKeyword("ASC")) {
        consume();
      } else if (isKeyword("DESC")) {
        direction = "DESC";
        consume();
      }
      orderBy.push({ expr, direction });
      if (peek()?.type === "COMMA") {
        consume();
      } else {
        break;
      }
    } while (true);
    clauseRanges.ORDER_BY = { start: oTok.start, end: tokens[pos - 1].end };
  }

  // ---- LIMIT ----
  let limit = null;
  if (isKeyword("LIMIT")) {
    const lTok = consume();
    const numTok = expectType("NUMBER", "integer after LIMIT");
    limit = Math.max(0, Math.floor(numTok.value));
    clauseRanges.LIMIT = { start: lTok.start, end: numTok.end };
  }

  if (peek()?.type === "SEMI") {
    consume();
  }

  if (peek() !== null) {
    const extra = peek();
    throw new SQLSyntaxError(
      `Unexpected '${extra.raw || extra.value}'`,
      extra.start
    );
  }

  return {
    distinct,
    columns,
    from,
    joins,
    where,
    groupBy,
    having,
    orderBy,
    limit,
    clauseRanges,
  };
}

export function formatExpr(expr) {
  if (!expr) return "";
  switch (expr.kind) {
    case "literal":
      return expr.raw;
    case "column":
    case "aggregate":
    case "wildcard":
      return expr.label;
    case "binary":
      return `${formatExpr(expr.left)} ${expr.op} ${formatExpr(expr.right)}`;
    case "logical":
      return `${formatExpr(expr.left)} ${expr.op} ${formatExpr(expr.right)}`;
    case "not":
      return `NOT (${formatExpr(expr.expr)})`;
    case "is_null":
      return `${formatExpr(expr.expr)} IS ${expr.negated ? "NOT " : ""}NULL`;
    case "in":
      return `${formatExpr(expr.left)} ${expr.negated ? "NOT " : ""}IN (${expr.values
        .map(formatExpr)
        .join(", ")})`;
    case "between":
      return `${formatExpr(expr.left)} ${expr.negated ? "NOT " : ""}BETWEEN ${formatExpr(
        expr.low
      )} AND ${formatExpr(expr.high)}`;
    case "like":
      return `${formatExpr(expr.left)} ${expr.negated ? "NOT " : ""}LIKE ${formatExpr(
        expr.pattern
      )}`;
    default:
      return "";
  }
}

/**
 * Rewrites the first JOIN clause in `sql` to `targetJoinKeyword`
 * (e.g. "INNER JOIN", "LEFT JOIN", "RIGHT JOIN", "FULL OUTER JOIN")
 * so clicking a JOIN-type pill lets learners compare join semantics immediately.
 */
export function rewriteFirstJoinType(sql, targetJoinKeyword, defaultOnClause = "") {
  const joinPattern =
    /\b(?:INNER\s+JOIN|LEFT\s+(?:OUTER\s+)?JOIN|RIGHT\s+(?:OUTER\s+)?JOIN|FULL\s+(?:OUTER\s+)?JOIN|CROSS\s+JOIN|JOIN)\b/i;

  if (!joinPattern.test(sql)) {
    return sql;
  }

  if (targetJoinKeyword.toUpperCase() === "CROSS JOIN") {
    // Replace JOIN keyword and strip the immediate ON ... up to next major clause
    return sql.replace(
      /\b(?:INNER\s+JOIN|LEFT\s+(?:OUTER\s+)?JOIN|RIGHT\s+(?:OUTER\s+)?JOIN|FULL\s+(?:OUTER\s+)?JOIN|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*(?:\s+(?:AS\s+)?(?!ON\b|WHERE\b|GROUP\b|HAVING\b|ORDER\b|LIMIT\b)[A-Za-z_][A-Za-z0-9_]*)?)\s+ON\s+[^\n;]+?(?=\s*(?:\bWHERE\b|\bGROUP\s+BY\b|\bHAVING\b|\bORDER\s+BY\b|\bLIMIT\b|\bINNER\b|\bLEFT\b|\bRIGHT\b|\bFULL\b|\bCROSS\b|\bJOIN\b|;|$))/i,
      "CROSS JOIN $1"
    );
  }

  // If currently CROSS JOIN without ON, restore default ON clause if provided
  if (/\bCROSS\s+JOIN\b/i.test(sql) && !/\bON\b/i.test(sql) && defaultOnClause) {
    return sql.replace(
      /\bCROSS\s+JOIN\s+([A-Za-z_][A-Za-z0-9_]*)/i,
      `${targetJoinKeyword} $1 ON ${defaultOnClause}`
    );
  }

  return sql.replace(joinPattern, targetJoinKeyword);
}
