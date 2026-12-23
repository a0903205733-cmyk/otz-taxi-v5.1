import fs from 'fs'; import assert from 'assert';
const html=fs.readFileSync('public/guest/index.html','utf8');
assert(html.includes('點選服務與地點')); assert(html.includes('下車地點可不填'));
assert(html.includes('bg-pattern')); assert(html.includes('pointer-events:none'));
console.log('v51137 ok');
