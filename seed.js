// Adds sample products so the shop isn't empty. Safe to run once; skips if products exist.
// Usage: npm run seed
const { db } = require('./db');

if (db.prepare('SELECT COUNT(*) n FROM products').get().n > 0) {
  console.log('Products already exist, nothing to do.');
  process.exit(0);
}

const S = [
  ['Brazilian Body Wave Bundle 18"', 'Human Hair', '100% virgin human hair, natural black. One bundle, about 100 g. Can be dyed and styled with heat.', 180000, 12],
  ['Peruvian Straight Bundle 22"', 'Human Hair', 'Silky straight virgin hair, double weft, minimal shedding. About 100 g.', 230000, 8],
  ['Kinky Curly Bundle 16"', 'Human Hair', 'Natural kinky curl texture that blends with 4a to 4c hair.', 165000, 6],
  ['Bob Lace Front Wig 12"', 'Wigs', '13x4 lace front, pre-plucked hairline, adjustable straps. Human hair.', 320000, 5],
  ['Long Straight HD Lace Wig 26"', 'Wigs', 'HD lace that melts into all skin tones. 180% density.', 650000, 3],
  ['Curly Headband Wig 18"', 'Wigs', 'No glue, no lace. Put on in 2 minutes. Comes with a headband.', 210000, 7],
  ['Shea Butter Body Cream 250 ml', 'Skincare', 'Rich moisturiser with Ugandan shea butter for dry skin.', 28000, 30],
  ['Vitamin C Brightening Serum 30 ml', 'Skincare', 'Evens skin tone and fades dark spots. Use in the morning with sunscreen.', 55000, 15],
  ['Gentle Foaming Face Wash 150 ml', 'Skincare', 'Daily cleanser for all skin types. Soap-free.', 32000, 20],
  ['Sunscreen SPF 50 50 ml', 'Skincare', 'Light, no white cast. For daily use.', 45000, 0],
  ['Ceramic Flat Iron', 'Beauty Equipment', 'Heats up in 30 seconds, adjustable temperature up to 230°C.', 120000, 9],
  ['Hooded Hair Dryer', 'Beauty Equipment', 'Salon-style hooded dryer with stand and timer.', 480000, 2],
  ['Ring Light 18" with Stand', 'Beauty Equipment', 'For make-up, lashes and content. Three colour modes.', 150000, 4],
];

// Simple placeholder images (inline SVG) so the sample shop looks tidy. Replace them in the admin page.
const colors = { 'Human Hair': '#6b3e26', Wigs: '#8a4f7d', Skincare: '#d98c5f', 'Beauty Equipment': '#3f6e75' };
function placeholder(name, cat) {
  const label = name.slice(0, 22).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="${colors[cat]}"/><circle cx="200" cy="170" r="80" fill="#fff" opacity=".18"/><text x="200" y="300" font-family="sans-serif" font-size="24" fill="#fff" text-anchor="middle">${label}</text></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

const ins = db.prepare('INSERT INTO products (name, category, description, price, image, stock) VALUES (?, ?, ?, ?, ?, ?)');
for (const [name, cat, desc, price, stock] of S) ins.run(name, cat, desc, price, placeholder(name, cat), stock);
console.log(`Added ${S.length} sample products.`);
