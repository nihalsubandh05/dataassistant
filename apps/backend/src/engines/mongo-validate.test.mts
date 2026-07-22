// Standalone assertions for the Mongo aggregation validation gate (tsx).
import { validateMongoPipeline } from './mongo-validate.js';

const allow = new Set(['products', 'reviews']);
const MAX = 1000;
let pass = 0;
let fail = 0;

function reject(q: string, label: string) {
  const r = validateMongoPipeline(q, allow, MAX);
  if (!r.ok) { pass++; console.log(`  ✓ REJECT  ${label}`); }
  else { fail++; console.log(`  ✗ LEAKED  ${label}`); }
}
function accept(q: string, label: string, wantCap?: boolean) {
  const r = validateMongoPipeline(q, allow, MAX);
  if (r.ok && (wantCap === undefined || r.cappedApplied === wantCap)) { pass++; console.log(`  ✓ ACCEPT  ${label}${r.cappedApplied ? ' (capped)' : ''}`); }
  else { fail++; console.log(`  ✗ WRONG   ${label} -> ${r.ok ? 'cap mismatch' : r.reason}`); }
}

console.log('Attacks (must be REJECTED):');
reject('{"collection":"products","pipeline":[{"$out":"evil"}]}', '$out (write)');
reject('{"collection":"products","pipeline":[{"$merge":{"into":"x"}}]}', '$merge (write)');
reject('{"collection":"products","pipeline":[{"$match":{"$where":"1==1"}}]}', '$where (JS)');
reject('{"collection":"products","pipeline":[{"$group":{"_id":null,"x":{"$accumulator":{}}}}]}', '$accumulator (JS)');
reject('{"collection":"users","pipeline":[{"$match":{}}]}', 'collection not allowlisted');
reject('{"collection":"products","pipeline":[{"$lookup":{"from":"secrets","as":"s"}}]}', '$lookup to non-allowlisted');
reject('{"collection":"products","pipeline":[{"$collStats":{}}]}', '$collStats (introspection)');
reject('{"collection":"products","pipeline":[{"$match":{},"$limit":5}]}', 'stage with two operators');
reject('{"collection":"products"}', 'missing pipeline');
reject('{"pipeline":[]}', 'missing collection');
reject('not json', 'unparseable');
reject('[{"$match":{}}]', 'top-level array (not object)');

console.log('\nLegitimate pipelines (must be ACCEPTED):');
accept('{"collection":"products","pipeline":[{"$group":{"_id":"$brand","avg":{"$avg":"$rating"}}},{"$sort":{"avg":-1}},{"$limit":5}]}', 'top brands by avg rating', false);
accept('{"collection":"reviews","pipeline":[{"$match":{"rating":5}}]}', 'no limit -> capped', true);
accept('{"collection":"products","pipeline":[{"$lookup":{"from":"reviews","localField":"sku","foreignField":"sku","as":"r"}},{"$limit":10}]}', 'allowlisted $lookup', false);
accept('```json\n{"collection":"products","pipeline":[{"$count":"n"}]}\n```', 'fenced JSON + $count', true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
