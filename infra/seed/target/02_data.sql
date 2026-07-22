-- ============================================================================
--  Synthetic e-commerce data.
--  Generated deterministically-ish with generate_series + random() at init.
--  Row counts (approx):
--    categories   8
--    products     240
--    customers    2,500
--    orders       8,000     (dates skewed toward recent -> visible growth)
--    order_items  ~20,000   (1-4 lines per order; price tied to product price)
--    inventory    ~570      (each product in ~60% of 4 warehouses)
-- ============================================================================

-- --- Categories (fixed) -----------------------------------------------------
INSERT INTO categories (name, slug) VALUES
  ('Electronics',            'electronics'),
  ('Fashion',                'fashion'),
  ('Home & Kitchen',         'home-kitchen'),
  ('Beauty & Personal Care', 'beauty-personal-care'),
  ('Grocery & Gourmet',      'grocery-gourmet'),
  ('Sports & Fitness',       'sports-fitness'),
  ('Books',                  'books'),
  ('Appliances',             'appliances');

-- --- Products ---------------------------------------------------------------
-- NOTE: the price LATERAL selects `g` so the subquery is CORRELATED — otherwise
-- Postgres hoists its random() to a single evaluation and every product gets the
-- same price. (Same volatility gotcha as the order-items note below.)
INSERT INTO products (name, sku, category_id, price, cost, is_active, created_at)
SELECT
  (ARRAY['Pro','Ultra','Max','Lite','Eco','Prime','Nova','Flex'])[1 + floor(random()*8)::int]
    || ' '
    || (ARRAY['Widget','Gadget','Runner','Kit','Bundle','Station','Gear','Classic'])[1 + floor(random()*8)::int]
    || ' ' || g,
  'SKU-' || lpad(g::text, 5, '0'),
  1 + floor(random()*8)::int,
  pr.price,
  round((pr.price * (0.40 + random()*0.35))::numeric, 2),   -- cost = 40-75% of price
  random() < 0.92,                                          -- ~8% inactive
  now() - (interval '1 day' * floor(random()*900)::int)
FROM generate_series(1, 240) AS g
-- price in INR (₹199 - ₹49,999)
CROSS JOIN LATERAL (SELECT round((199 + random()*49800)::numeric, 0) AS price, g AS _row) AS pr;

-- --- Customers --------------------------------------------------------------
-- All of first name, last name, and region are computed in ONE LATERAL that
-- references `g` (via the region CASE) — that correlation forces the whole
-- subquery, including its random() name picks, to re-evaluate per row. Without
-- a g-reference Postgres hoists the random() once and every customer comes out
-- identical. Region uses a fixed weighted split (North 30 / West 25 / South 25 /
-- East 12 / Central 8) across Indian sales zones.
INSERT INTO customers (full_name, email, region, country, signup_date)
SELECT
  parts.fn || ' ' || parts.ln,
  lower(replace(parts.fn, ' ', '') || '.' || parts.ln || '.' || g || '@example.in'),
  (ARRAY['North India','West India','South India','East India','Central India'])[parts.reg_idx],
  'India',
  CURRENT_DATE - floor(random()*1095)::int          -- signed up within ~3 years
FROM generate_series(1, 2500) AS g
CROSS JOIN LATERAL (
  SELECT
    (ARRAY['Aarav','Vivaan','Ananya','Diya','Rohan','Priya','Kabir','Ishaan',
           'Meera','Sneha','Arjun','Kavya','Aditya','Riya','Vikram','Neha',
           'Rahul','Pooja','Karthik','Ayesha'])[1 + floor(random()*20)::int] AS fn,
    (ARRAY['Sharma','Verma','Patel','Reddy','Nair','Iyer','Gupta','Singh',
           'Das','Menon','Rao','Chopra','Bose','Kulkarni','Joshi','Mehta',
           'Pillai','Banerjee','Chauhan','Desai'])[1 + floor(random()*20)::int] AS ln,
    (CASE
       WHEN g % 100 < 30 THEN 1   -- North India
       WHEN g % 100 < 55 THEN 2   -- West India
       WHEN g % 100 < 80 THEN 3   -- South India
       WHEN g % 100 < 92 THEN 4   -- East India
       ELSE 5                     -- Central India
     END) AS reg_idx
) AS parts;

-- --- Orders -----------------------------------------------------------------
-- order_date is skewed toward the present (power(random(),1.6)) so more recent
-- months have more orders -> "which regions are growing" has real signal.
INSERT INTO orders (customer_id, status, order_date)
SELECT
  1 + floor(random()*2500)::int,
  (ARRAY['completed','completed','completed','completed','shipped',
         'processing','cancelled','returned'])[1 + floor(random()*8)::int],
  CURRENT_DATE - floor(power(random(), 1.6) * 730)::int
FROM generate_series(1, 8000) AS g;

-- --- Order items ------------------------------------------------------------
-- 1-4 lines per order; unit_price derived from the product's list price (+/-10%)
-- so revenue and margin analysis are meaningful.
--
-- NOTE: line count and product pick are derived from the order id (not random())
-- on purpose. A volatile random() inside a generate_series bound or a LATERAL
-- filter is NOT re-evaluated per outer row in Postgres, which silently collapses
-- the join. Deriving from o.id keeps it correlated, deterministic, and varied.
-- random() is kept only in unit_price, where per-row volatility is fine.
INSERT INTO order_items (order_id, product_id, quantity, unit_price)
SELECT
  o.id,
  p.id,
  1 + (o.id + line) % 4,                                  -- 1-4 units
  round((p.price * (0.90 + random()*0.20))::numeric, 2)
FROM orders AS o
CROSS JOIN LATERAL generate_series(1, 1 + o.id % 4) AS line   -- 1-4 lines/order
CROSS JOIN LATERAL (
  SELECT id, price FROM products WHERE id = 1 + ((o.id * 31 + line * 17) % 240)
) AS p;

-- --- Inventory --------------------------------------------------------------
INSERT INTO inventory (product_id, warehouse, quantity_on_hand, reorder_level)
SELECT
  p.id,
  w,
  floor(random()*400)::int,
  (20 + floor(random()*60))::int
FROM products AS p
CROSS JOIN unnest(ARRAY['Mumbai-DC','Delhi-DC','Bengaluru-DC','Kolkata-DC']) AS w
WHERE random() < 0.6;   -- each product stocked in ~60% of warehouses

-- Refresh planner statistics so queries plan well immediately.
ANALYZE;
