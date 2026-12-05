// Static language check: every key of the German tables exists in en and hu (T and T2 in app.js, plus the keys
// added with Object.assign), and no German UI text is written into app.js outside those tables (comments ignored).
// Exit code 1 with a list when something is missing.
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const block = name => { const i = src.indexOf('const ' + name + ' = {'); if (i < 0) return null; let d = 0, j = src.indexOf('{', i); const s = j; for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && !--d) break; } return [i, j + 1, src.slice(s, j + 1)]; };
const pl = (n, o, m) => n === 1 ? o : m, S = { lang: 'de' };
const problems = [], ranges = [];
for (const name of ['T', 'T2']) {
  const b = block(name); if (!b) continue; ranges.push([b[0], b[1]]);
  const obj = new Function('pl', 'S', 'esc', 'return ' + b[2])(pl, S, x => x);
  // keys added later with Object.assign(T.xx, {...})
  for (const m of src.matchAll(new RegExp(`Object\\.assign\\(${name}\\.(\\w+), \\{`, 'g'))) {
    let d = 0, j = src.indexOf('{', m.index); const s = j; for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && !--d) break; }
    ranges.push([m.index, j + 1]); Object.assign(obj[m[1]] = obj[m[1]] || {}, new Function('pl', 'S', 'esc', 'return ' + src.slice(s, j + 1))(pl, S, x => x));
  }
  for (const l of ['en', 'hu']) for (const k of Object.keys(obj.de)) if (!(k in (obj[l] || {})) && !/^(lang_|ln$)/.test(k)) problems.push(`${name}.${l} misses "${k}"`);
}
// parts only the trip owner sees on the laptop (sync panel) may stay German: between i18n-owner-start/-end markers
const ownerOnly = [...src.matchAll(/i18n-owner-start/g)].map(m => [m.index, src.indexOf('i18n-owner-end', m.index)]);
// German UI words in the code's texts (string and template parts), found with a real JS parser
const acorn = require('acorn'), walk = require('acorn-walk');
const WORDS = /\b(Tag|Tage|Tagen|Reise|Reisen|Zurück|Öffnen|Länder|Besucht|Ausgewählt|Konto|Tempo|Std\.|Karte|Wetter|Ausgaben|Geplant|Unterwegs|Zuletzt|Aufgang|Untergang|Willkommen|Unsere|Alle|Jahr|Jetzt|Fotos|Rückblick|Vorname|Anmelden|Abmelden|angemeldet|Schriftgrösse|Gross|Sehr|schicken|teilen|Diesen|Fertig|Alles|Schliessen|nochmals|Andere|Adresse|und|oder|nicht|wir|du|dich|dir|deine?n?|ist|sind|haben|einen?|bitte|Bitte|noch|schon|geändert|weiter|zum|Zum|aus|vor|nach|bei|bleibst|bekommst|abgelaufen|geschickt)\b/;
const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowReturnOutsideFunction: true });
const inside = n => ranges.concat(ownerOnly).some(([a, b]) => n.start >= a && n.end <= b);
const check = (text, n) => { if (typeof text !== 'string' || inside(n)) return; const t = text.replace(/<[^>]*>/g, tag => ' ' + (tag.match(/(?:aria-label|title|placeholder|alt)="[^"]*"/g) || []).map(x => x.split('="')[1].slice(0, -1)).join(' ') + ' ');
  if (/^[#.\w-]+$/.test(text.trim()) || !WORDS.test(t)) return; // class names, ids, keys
  const w = t.match(WORDS)[0]; problems.push(`app.js line ${n.loc.start.line}: German text in code: …${t.slice(Math.max(0, t.indexOf(w) - 30), t.indexOf(w) + 50).replace(/\s+/g, ' ').trim()}…`); };
walk.full(ast, n => { if (n.type === 'Literal') check(n.value, n); else if (n.type === 'TemplateElement') check(n.value.cooked, n); });
if (problems.length) { console.log(problems.join('\n')); process.exit(1); }
console.log('languages: all keys in de, en, hu; no German text in code');
