-- ============================================================================
--  Target database schema: a synthetic e-commerce business.
--  Designed so aggregation questions are interesting (revenue, regions, trends).
--  Comments on tables/columns are intentionally rich — the schema indexer
--  reads them (obj_description / col_description) to build NL descriptions.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  Categories
-- ---------------------------------------------------------------------------
CREATE TABLE categories (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    slug        TEXT NOT NULL UNIQUE
);
COMMENT ON TABLE categories IS 'Product categories such as Electronics, Apparel, Home. Each product belongs to one category.';
COMMENT ON COLUMN categories.name IS 'Human-readable category name.';

-- ---------------------------------------------------------------------------
--  Products
-- ---------------------------------------------------------------------------
CREATE TABLE products (
    id            SERIAL PRIMARY KEY,
    name          TEXT NOT NULL,
    sku           TEXT NOT NULL UNIQUE,
    category_id   INTEGER NOT NULL REFERENCES categories(id),
    price         NUMERIC(10,2) NOT NULL,   -- selling price in Indian Rupees (INR, ₹)
    cost          NUMERIC(10,2) NOT NULL,   -- unit cost in INR, ₹ (price - cost = margin)
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE products IS 'Catalog of products for sale. Links to a category. price is the retail price, cost is what the business pays; margin = price - cost. All money values are in Indian Rupees (₹).';
COMMENT ON COLUMN products.price IS 'Retail selling price in Indian Rupees (INR, ₹).';
COMMENT ON COLUMN products.cost IS 'Unit cost to the business in INR (₹).';
COMMENT ON COLUMN products.is_active IS 'Whether the product is currently sold.';

-- ---------------------------------------------------------------------------
--  Customers
-- ---------------------------------------------------------------------------
CREATE TABLE customers (
    id            SERIAL PRIMARY KEY,
    full_name     TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    region        TEXT NOT NULL,   -- sales region: North India, West India, South India, East India, Central India
    country       TEXT NOT NULL,
    signup_date   DATE NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE customers IS 'Registered customers who place orders. region is the high-level sales region, useful for "which regions are growing" analysis.';
COMMENT ON COLUMN customers.region IS 'High-level sales region: North India, West India, South India, East India, or Central India.';
COMMENT ON COLUMN customers.signup_date IS 'Date the customer registered — useful for cohort/growth analysis.';

-- ---------------------------------------------------------------------------
--  Orders
-- ---------------------------------------------------------------------------
CREATE TABLE orders (
    id            SERIAL PRIMARY KEY,
    customer_id   INTEGER NOT NULL REFERENCES customers(id),
    status        TEXT NOT NULL,   -- completed, shipped, processing, cancelled, returned
    order_date    DATE NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE orders IS 'Customer orders. Each order has many order_items. status indicates fulfillment state; revenue should typically count only non-cancelled/non-returned orders. order_date drives time-series and "last quarter" questions.';
COMMENT ON COLUMN orders.status IS 'Order status: completed, shipped, processing, cancelled, or returned.';
COMMENT ON COLUMN orders.order_date IS 'Date the order was placed.';

-- ---------------------------------------------------------------------------
--  Order items (line items)
-- ---------------------------------------------------------------------------
CREATE TABLE order_items (
    id            SERIAL PRIMARY KEY,
    order_id      INTEGER NOT NULL REFERENCES orders(id),
    product_id    INTEGER NOT NULL REFERENCES products(id),
    quantity      INTEGER NOT NULL,
    unit_price    NUMERIC(10,2) NOT NULL   -- price captured at time of sale
);
COMMENT ON TABLE order_items IS 'Line items within an order. Revenue for a line = quantity * unit_price. Join to orders for date/status and to products for category. unit_price is the price at the time of sale (may differ from current products.price).';
COMMENT ON COLUMN order_items.unit_price IS 'Per-unit price at the time of sale in INR (₹).';
COMMENT ON COLUMN order_items.quantity IS 'Number of units of the product in this line.';

-- ---------------------------------------------------------------------------
--  Inventory
-- ---------------------------------------------------------------------------
CREATE TABLE inventory (
    id                SERIAL PRIMARY KEY,
    product_id        INTEGER NOT NULL REFERENCES products(id),
    warehouse         TEXT NOT NULL,   -- Mumbai-DC, Delhi-DC, Bengaluru-DC, Kolkata-DC
    quantity_on_hand  INTEGER NOT NULL,
    reorder_level     INTEGER NOT NULL,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (product_id, warehouse)
);
COMMENT ON TABLE inventory IS 'Current stock levels per product per warehouse. A product is low on stock when quantity_on_hand < reorder_level.';
COMMENT ON COLUMN inventory.quantity_on_hand IS 'Units currently in stock at the warehouse.';
COMMENT ON COLUMN inventory.reorder_level IS 'Stock threshold below which the product should be reordered.';

-- ---------------------------------------------------------------------------
--  Helpful indexes for common query patterns.
-- ---------------------------------------------------------------------------
CREATE INDEX idx_orders_customer     ON orders(customer_id);
CREATE INDEX idx_orders_date         ON orders(order_date);
CREATE INDEX idx_order_items_order   ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);
CREATE INDEX idx_products_category   ON products(category_id);
CREATE INDEX idx_customers_region    ON customers(region);
