import fs from 'fs'; import assert from 'assert';
const html=fs.readFileSync('public/guest/index.html','utf8');
assert(html.includes('<title id="pageTitle">OTZ車隊叫車</title>'),'title without guest-web wording');
assert(!html.includes('叫車｜客人網頁'),'dynamic title without guest-web wording');
assert(html.includes('M540 0 L540 30'),'gold ribbon kept');
assert(html.includes('點選服務與地點'),'description kept');
console.log('v51138 ok');
