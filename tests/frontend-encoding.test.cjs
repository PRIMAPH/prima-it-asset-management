const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('frontend files decode as UTF-8 and application text has no encoding artifacts', () => {
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { scan(file); continue; }
      if (!/\.(html|js|css|json)$/.test(file)) continue;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
      if (file.endsWith('.html')) assert.match(text, /charset\s*=\s*["']?utf-8/i, file);
      // Vendor code-page tables intentionally contain replacement characters.
      if (!file.split(path.sep).includes('vendor')) {
        assert.doesNotMatch(text, /\uFFFD|\u00e2\u20ac|\u00f0\u0178|PRIMA \?|What\?s New/, file);
      }
    }
  }
  scan('public');
  if (fs.existsSync('views')) scan('views');
});
