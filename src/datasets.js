// ============================================================================
// Sample Relational Schemas, Indexes & Guided Query Presets
// ============================================================================

export const DATASETS = {
  ecommerce: {
    id: "ecommerce",
    name: "E-Commerce Store",
    description: "Customers, orders (including unmatched guest/inactive records), and products.",
    tables: {
      customers: {
        name: "customers",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "name", type: "TEXT" },
          { name: "tier", type: "TEXT" },
          { name: "city", type: "TEXT" },
        ],
        rows: [
          { id: 1, name: "Alice Chen", tier: "Enterprise", city: "Seattle" },
          { id: 2, name: "Marcus Vance", tier: "Pro", city: "Austin" },
          { id: 3, name: "Priya Nair", tier: "Enterprise", city: "Boston" },
          { id: 4, name: "Liam O'Connor", tier: "Starter", city: "Denver" },
          { id: 5, name: "Sofia Reyes", tier: "Pro", city: "Seattle" },
          { id: 6, name: "Elena Rostova", tier: "Starter", city: "Chicago" },
        ],
      },
      orders: {
        name: "orders",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "customer_id", type: "INT", fk: "customers.id" },
          { name: "product_id", type: "INT", fk: "products.id" },
          { name: "amount", type: "INT" },
          { name: "status", type: "TEXT" },
        ],
        rows: [
          { id: 101, customer_id: 1, product_id: 10, amount: 320, status: "paid" },
          { id: 102, customer_id: 2, product_id: 12, amount: 145, status: "paid" },
          { id: 103, customer_id: 1, product_id: 11, amount: 210, status: "paid" },
          { id: 104, customer_id: 3, product_id: 10, amount: 320, status: "paid" },
          { id: 105, customer_id: 5, product_id: 13, amount: 85, status: "refunded" },
          { id: 106, customer_id: 2, product_id: 14, amount: 260, status: "paid" },
          { id: 107, customer_id: 3, product_id: 12, amount: 145, status: "paid" },
          { id: 108, customer_id: null, product_id: 11, amount: 210, status: "paid" },
        ],
      },
      products: {
        name: "products",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "title", type: "TEXT" },
          { name: "category", type: "TEXT" },
          { name: "price", type: "INT" },
        ],
        rows: [
          { id: 10, title: "Cloud Analytics Seat", category: "Software", price: 320 },
          { id: 11, title: "Query Profiler Pro", category: "Software", price: 210 },
          { id: 12, title: "NVMe Storage Pack", category: "Hardware", price: 145 },
          { id: 13, title: "USB-C Security Key", category: "Security", price: 85 },
          { id: 14, title: "Hardware Firewall", category: "Security", price: 260 },
        ],
      },
    },
    defaultIndexes: [
      { table: "customers", column: "id", unique: true, locked: true },
      { table: "orders", column: "id", unique: true, locked: true },
      { table: "orders", column: "customer_id", unique: false, locked: false },
      { table: "orders", column: "amount", unique: false, locked: false },
      { table: "products", column: "id", unique: true, locked: true },
    ],
  },

  engineering: {
    id: "engineering",
    name: "Engineering Org",
    description: "Departments, employees (including unassigned contractors), and active projects.",
    tables: {
      departments: {
        name: "departments",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "dept_name", type: "TEXT" },
          { name: "floor", type: "INT" },
          { name: "budget", type: "INT" },
        ],
        rows: [
          { id: 1, dept_name: "Systems", floor: 4, budget: 640 },
          { id: 2, dept_name: "Security", floor: 5, budget: 520 },
          { id: 3, dept_name: "Data Platform", floor: 3, budget: 710 },
          { id: 4, dept_name: "Design", floor: 2, budget: 380 },
          { id: 5, dept_name: "Quantum Lab", floor: 6, budget: 450 },
        ],
      },
      employees: {
        name: "employees",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "name", type: "TEXT" },
          { name: "dept_id", type: "INT", fk: "departments.id" },
          { name: "role", type: "TEXT" },
          { name: "salary", type: "INT" },
        ],
        rows: [
          { id: 201, name: "Devon Brooks", dept_id: 1, role: "Staff Engineer", salary: 185 },
          { id: 202, name: "Hannah Kim", dept_id: 2, role: "Security Lead", salary: 175 },
          { id: 203, name: "Omar Farooq", dept_id: 3, role: "DB Architect", salary: 190 },
          { id: 204, name: "Chloe Park", dept_id: 1, role: "Systems Eng", salary: 148 },
          { id: 205, name: "Mateo Silva", dept_id: 3, role: "Data Engineer", salary: 152 },
          { id: 206, name: "Nadia Lin", dept_id: 4, role: "Product Designer", salary: 138 },
          { id: 207, name: "Tariq Aziz", dept_id: 2, role: "AppSec Eng", salary: 158 },
          { id: 208, name: "Samira Patel", dept_id: null, role: "Contractor", salary: 142 },
        ],
      },
      projects: {
        name: "projects",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "lead_id", type: "INT", fk: "employees.id" },
          { name: "project_name", type: "TEXT" },
          { name: "hours", type: "INT" },
        ],
        rows: [
          { id: 501, lead_id: 201, project_name: "Zero-Copy IPC", hours: 120 },
          { id: 502, lead_id: 202, project_name: "mTLS Mesh", hours: 95 },
          { id: 503, lead_id: 203, project_name: "Columnar Cache", hours: 160 },
          { id: 504, lead_id: 205, project_name: "CDC Pipeline", hours: 110 },
          { id: 505, lead_id: 207, project_name: "SAST Runner", hours: 80 },
        ],
      },
    },
    defaultIndexes: [
      { table: "departments", column: "id", unique: true, locked: true },
      { table: "employees", column: "id", unique: true, locked: true },
      { table: "employees", column: "dept_id", unique: false, locked: false },
      { table: "employees", column: "salary", unique: false, locked: false },
      { table: "projects", column: "id", unique: true, locked: true },
      { table: "projects", column: "lead_id", unique: false, locked: false },
    ],
  },

  university: {
    id: "university",
    name: "University Courses",
    description: "Students, course enrollments, and computer science catalog.",
    tables: {
      students: {
        name: "students",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "name", type: "TEXT" },
          { name: "major", type: "TEXT" },
          { name: "gpa", type: "FLOAT" },
        ],
        rows: [
          { id: 1, name: "Maya Thompson", major: "CS", gpa: 3.9 },
          { id: 2, name: "Ethan Wright", major: "Math", gpa: 3.6 },
          { id: 3, name: "Zoe Nakamura", major: "CS", gpa: 3.8 },
          { id: 4, name: "Lucas Meyer", major: "Physics", gpa: 3.4 },
          { id: 5, name: "Aria Hassan", major: "CS", gpa: 3.7 },
          { id: 6, name: "Noah Bennett", major: "Math", gpa: 3.5 },
        ],
      },
      enrollments: {
        name: "enrollments",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "student_id", type: "INT", fk: "students.id" },
          { name: "course_id", type: "INT", fk: "courses.id" },
          { name: "score", type: "INT" },
        ],
        rows: [
          { id: 301, student_id: 1, course_id: 410, score: 96 },
          { id: 302, student_id: 1, course_id: 420, score: 92 },
          { id: 303, student_id: 2, course_id: 410, score: 88 },
          { id: 304, student_id: 3, course_id: 430, score: 95 },
          { id: 305, student_id: 4, course_id: 420, score: 81 },
          { id: 306, student_id: 5, course_id: 410, score: 91 },
          { id: 307, student_id: 3, course_id: 410, score: 94 },
        ],
      },
      courses: {
        name: "courses",
        primaryKey: "id",
        columns: [
          { name: "id", type: "INT", pk: true },
          { name: "code", type: "TEXT" },
          { name: "subject", type: "TEXT" },
          { name: "credits", type: "INT" },
        ],
        rows: [
          { id: 410, code: "CS-410", subject: "Database Internals", credits: 4 },
          { id: 420, code: "CS-420", subject: "Distributed Systems", credits: 4 },
          { id: 430, code: "CS-430", subject: "Applied Cryptography", credits: 3 },
          { id: 440, code: "CS-440", subject: "Compiler Design", credits: 4 },
        ],
      },
    },
    defaultIndexes: [
      { table: "students", column: "id", unique: true, locked: true },
      { table: "enrollments", column: "id", unique: true, locked: true },
      { table: "enrollments", column: "student_id", unique: false, locked: false },
      { table: "enrollments", column: "score", unique: false, locked: false },
      { table: "courses", column: "id", unique: true, locked: true },
    ],
  },
};

export const QUERY_PRESETS = [
  {
    id: "inner-join-index",
    dataset: "ecommerce",
    label: "1. INNER JOIN + Indexed Filter",
    badge: "JOIN + INDEX",
    description: "Matches customers to paid high-value orders using the customer_id B-Tree index.",
    sql: `SELECT customers.name, customers.tier, orders.id AS order_id, orders.amount
FROM customers
INNER JOIN orders ON customers.id = orders.customer_id
WHERE orders.amount >= 200 AND orders.status = 'paid'
ORDER BY orders.amount DESC`,
  },
  {
    id: "left-join-nulls",
    dataset: "ecommerce",
    label: "2. LEFT JOIN (Unmatched Rows)",
    badge: "LEFT JOIN",
    description: "Preserves every customer—even Liam and Elena with zero orders—padding missing columns with NULL.",
    sql: `SELECT customers.name, customers.city, orders.id AS order_id, orders.amount
FROM customers
LEFT JOIN orders ON customers.id = orders.customer_id
ORDER BY customers.id ASC`,
  },
  {
    id: "full-outer-join",
    dataset: "ecommerce",
    label: "3. FULL OUTER JOIN (Both Sides)",
    badge: "FULL JOIN",
    description: "Reveals both customers without orders AND guest order #108 where customer_id IS NULL.",
    sql: `SELECT customers.name, orders.id AS order_id, orders.amount, orders.status
FROM customers
FULL OUTER JOIN orders ON customers.id = orders.customer_id`,
  },
  {
    id: "group-by-having",
    dataset: "ecommerce",
    label: "4. GROUP BY + Aggregates + HAVING",
    badge: "GROUP BY",
    description: "Groups paid orders by customer tier, computing order count and revenue before filtering buckets with HAVING.",
    sql: `SELECT customers.tier, COUNT(orders.id) AS order_count, SUM(orders.amount) AS total_spend, AVG(orders.amount) AS avg_order
FROM customers
INNER JOIN orders ON customers.id = orders.customer_id
WHERE orders.status = 'paid'
GROUP BY customers.tier
HAVING COUNT(orders.id) >= 2
ORDER BY total_spend DESC`,
  },
  {
    id: "btree-range-seek",
    dataset: "ecommerce",
    label: "5. B-Tree Range Seek vs Full Scan",
    badge: "INDEX SEEK",
    description: "Uses idx_orders_amount to prune subtrees and jump straight to orders >= 210. Toggle orders.amount index off to compare!",
    sql: `SELECT id, customer_id, amount, status
FROM orders
WHERE amount >= 210
ORDER BY amount ASC`,
  },
  {
    id: "three-table-join",
    dataset: "ecommerce",
    label: "6. Chained 3-Table JOIN + Category Rollup",
    badge: "MULTI-JOIN",
    description: "Joins customers -> orders -> products and aggregates revenue by product category.",
    sql: `SELECT products.category, COUNT(orders.id) AS units_sold, SUM(orders.amount) AS revenue
FROM customers
INNER JOIN orders ON customers.id = orders.customer_id
INNER JOIN products ON orders.product_id = products.id
WHERE orders.status = 'paid'
GROUP BY products.category
ORDER BY revenue DESC`,
  },
  {
    id: "eng-dept-rollup",
    dataset: "engineering",
    label: "7. Dept Headcount & Salary Rollup",
    badge: "ORG DATA",
    description: "LEFT JOINs departments with employees so 0-headcount Quantum Lab still appears in GROUP BY.",
    sql: `SELECT departments.dept_name, COUNT(employees.id) AS headcount, AVG(employees.salary) AS avg_salary_k
FROM departments
LEFT JOIN employees ON departments.id = employees.dept_id
GROUP BY departments.dept_name
ORDER BY headcount DESC`,
  },
  {
    id: "uni-honors-join",
    dataset: "university",
    label: "8. University Course Averages",
    badge: "UNIVERSITY",
    description: "Computes enrollment count and top scores per CS course using indexed student/course joins.",
    sql: `SELECT courses.code, courses.subject, COUNT(enrollments.id) AS enrolled, AVG(enrollments.score) AS avg_score
FROM courses
LEFT JOIN enrollments ON courses.id = enrollments.course_id
GROUP BY courses.code, courses.subject
ORDER BY enrolled DESC`,
  },
];

export function cloneDataset(datasetId) {
  const source = DATASETS[datasetId] || DATASETS.ecommerce;
  return JSON.parse(JSON.stringify(source));
}
