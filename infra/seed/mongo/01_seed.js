/* eslint-disable */
// ============================================================================
//  MongoDB seed: Indian product catalog + customer reviews (polyglot store).
//  Runs once on first container init (mongosh, db = catalog, root auth).
//  Creates a read-only user the backend connects as, then populates two
//  collections with document-shaped data that Postgres doesn't hold:
//     products : rich catalog docs (brand, price ₹, rating, specs{}, tags[])
//     reviews  : customer reviews (rating, title, body, city, verified)
//  Questions about brands, ratings, reviews, specs route HERE; sales/orders
//  route to Postgres.
// ============================================================================

// --- Read-only user (defense-in-depth alongside the query validator) --------
db.createUser({
  user: 'ro_user',
  pwd: 'ro_pass',
  roles: [{ role: 'read', db: 'catalog' }],
});

// --- Deterministic-ish RNG so re-seeds look stable --------------------------
let _seed = 42;
function rnd() {
  _seed = (_seed * 1103515245 + 12345) & 0x7fffffff;
  return _seed / 0x7fffffff;
}
function pick(arr) {
  return arr[Math.floor(rnd() * arr.length)];
}
function between(lo, hi) {
  return lo + Math.floor(rnd() * (hi - lo + 1));
}
function round1(n) {
  return Math.round(n * 10) / 10;
}

const CATEGORIES = {
  Audio: { brands: ['boAt', 'Noise', 'JBL', 'OnePlus'], types: ['Headphones', 'Earbuds', 'Soundbar', 'Speaker'], lo: 799, hi: 12999 },
  Mobiles: { brands: ['Xiaomi', 'Samsung', 'OnePlus', 'realme', 'vivo'], types: ['Smartphone', '5G Phone', 'Tablet'], lo: 8999, hi: 79999 },
  Wearables: { brands: ['Noise', 'boAt', 'Fastrack', 'Titan'], types: ['Smartwatch', 'Fitness Band'], lo: 1299, hi: 24999 },
  'Home Appliances': { brands: ['Bajaj', 'Prestige', 'Havells', 'Philips'], types: ['Mixer Grinder', 'Air Fryer', 'Iron', 'Ceiling Fan'], lo: 799, hi: 18999 },
  Kitchen: { brands: ['Prestige', 'Milton', 'Cello', 'Borosil'], types: ['Cookware Set', 'Water Bottle', 'Pressure Cooker', 'Lunch Box'], lo: 299, hi: 4999 },
  Furniture: { brands: ['Wakefit', 'Sleepwell', 'Nilkamal', 'Urban Ladder'], types: ['Mattress', 'Office Chair', 'Study Table', 'Bookshelf'], lo: 1999, hi: 34999 },
  Beauty: { brands: ['Mamaearth', 'Lakme', 'Himalaya', 'Nykaa'], types: ['Face Wash', 'Moisturizer', 'Shampoo', 'Sunscreen'], lo: 149, hi: 1499 },
  Fashion: { brands: ['Allen Solly', 'Peter England', 'Fabindia', 'Levis'], types: ['Kurta', 'Jeans', 'Formal Shirt', 'Sneakers'], lo: 499, hi: 5999 },
};

const COLORS = ['Black', 'White', 'Blue', 'Grey', 'Maroon', 'Rose Gold', 'Green'];
const CITIES = ['Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Chennai', 'Pune', 'Kolkata', 'Ahmedabad', 'Jaipur', 'Kochi'];
const FIRST = ['Aarav', 'Vivaan', 'Ananya', 'Diya', 'Rohan', 'Priya', 'Kabir', 'Ishaan', 'Meera', 'Sneha', 'Arjun', 'Kavya', 'Aditya', 'Riya', 'Vikram', 'Neha'];
const LAST = ['Sharma', 'Verma', 'Patel', 'Reddy', 'Nair', 'Iyer', 'Gupta', 'Singh', 'Das', 'Menon', 'Rao', 'Chopra', 'Bose', 'Kulkarni'];
const REVIEW_TITLES = ['Great value for money', 'Totally worth it', 'Decent but not great', 'Loved it!', 'Could be better', 'Excellent quality', 'Just okay', 'Highly recommended'];
const REVIEW_BODIES = [
  'Delivery was quick and the product works as described.',
  'Good build quality and battery life. Happy with the purchase.',
  'Value for money product, does the job well.',
  'Packaging could be better but the product is fine.',
  'Using it for a month now, no complaints so far.',
  'Slightly overpriced for what it offers.',
  'Amazing product, exceeded my expectations!',
  'Works well but customer service needs improvement.',
];

const categoryNames = Object.keys(CATEGORIES);
const products = [];
const reviews = [];

for (let i = 1; i <= 180; i++) {
  const category = pick(categoryNames);
  const c = CATEGORIES[category];
  const brand = pick(c.brands);
  const type = pick(c.types);
  const price = between(c.lo, c.hi);
  const mrp = Math.round(price * (1 + rnd() * 0.4)); // MRP >= price
  const rating = round1(3.2 + rnd() * 1.7); // 3.2 - 4.9
  const numReviews = between(5, 400);
  const sku = 'SKU-' + String(i).padStart(5, '0');

  products.push({
    sku: sku,
    title: brand + ' ' + type + ' ' + (1000 + i),
    brand: brand,
    category: category,
    price: price, // in INR (₹)
    mrp: mrp,
    discount_pct: Math.round((1 - price / mrp) * 100),
    rating: rating,
    num_reviews: numReviews,
    in_stock: rnd() < 0.9,
    tags: [category.toLowerCase(), brand.toLowerCase(), type.toLowerCase().split(' ')[0]],
    specifications: {
      color: pick(COLORS),
      warranty_months: pick([6, 12, 24]),
      weight_g: between(80, 4000),
    },
    launched_on: new Date(Date.now() - between(30, 900) * 86400000),
  });

  // 2-5 reviews per product, ratings near the product rating.
  const rc = between(2, 5);
  for (let r = 0; r < rc; r++) {
    const rr = Math.max(1, Math.min(5, Math.round(rating + (rnd() - 0.5) * 2)));
    reviews.push({
      sku: sku,
      product_title: products[products.length - 1].title,
      brand: brand,
      category: category,
      customer_name: pick(FIRST) + ' ' + pick(LAST),
      city: pick(CITIES),
      rating: rr,
      title: pick(REVIEW_TITLES),
      body: pick(REVIEW_BODIES),
      verified_purchase: rnd() < 0.8,
      helpful_votes: between(0, 120),
      created_at: new Date(Date.now() - between(1, 400) * 86400000),
    });
  }
}

db.products.insertMany(products);
db.reviews.insertMany(reviews);

db.products.createIndex({ sku: 1 }, { unique: true });
db.products.createIndex({ brand: 1 });
db.products.createIndex({ category: 1 });
db.reviews.createIndex({ sku: 1 });

print('Seeded catalog: ' + db.products.countDocuments() + ' products, ' + db.reviews.countDocuments() + ' reviews');
