import assert from 'node:assert';import fs from 'node:fs';
const html=fs.readFileSync('public/guest/index.html','utf8');
assert(html.includes('font-size:44px'));assert(html.includes('padding:10px 6px 2px'));assert(html.includes('height:26px'));
console.log('v51136 ok');
