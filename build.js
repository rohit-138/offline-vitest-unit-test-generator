// node build.js -> vitest-ut-generator.html, the whole app in one file
const fs = require('fs'), path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const html = read('index.html')
  .replace(/<link rel="stylesheet" href="([^"]+)">/, (_, f) => `<style>\n${read(f)}</style>`)
  .replace(/<script src="([^"]+)"><\/script>/g, (_, f) => `<script>\n${read(f).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')}\n</script>`);
fs.writeFileSync(path.join(__dirname, 'vitest-ut-generator.html'), html);
