/* 30 made-up products with codes shaped like the real ones, for a TEST database only. */
const CODES = [];
for (let i = 1; i <= 29; i++) CODES.push(`TEST-${String(i).padStart(2, "0")}/MUG-${String(i).padStart(4, "0")}`);
CODES.push("TEST 30/MUG-0030");   // a code with a space, like some real ones
module.exports = CODES.map((code, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, code,
  name: `Test product ${i + 1}`, category: "Test", description: "Fake product for testing", price: i % 3 ? i + 0.5 : null }));
