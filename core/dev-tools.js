// Coding help on real folders: scan a project, search code, outline a file, collect TODOs.
// Reads only, only inside the folders the owner connected, same confinement as the file tools. Contents are untrusted data.

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { codeOutline, findTodos } from '../src/packs/code.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv', 'target', 'coverage', '.next']);
const SECRETISH = /(^|\/)(\.env.*|.*\.(pem|key|p12|pfx|kdbx)|id_(rsa|ed25519).*|.*token.*|.*secret.*|credentials.*)$/i;
const LANG = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', jsx: 'JavaScript', py: 'Python', java: 'Java', kt: 'Kotlin', go: 'Go', rs: 'Rust', c: 'C', h: 'C', cpp: 'C++', cs: 'C#', rb: 'Ruby', php: 'PHP', swift: 'Swift', html: 'HTML', css: 'CSS', sh: 'Shell', md: 'Markdown', json: 'JSON', yml: 'YAML', yaml: 'YAML', sql: 'SQL' };
const str = (description) => ({ type: 'string', description });
const wrap = (p, t) => `<untrusted source="code:${p}">\n${t}\n</untrusted>`;

export function devTools({ files }) {
  async function walk(startFull, shown, visit, { maxFiles = 3000, maxDepth = 8 } = {}) {
    let n = 0;
    const go = async (dir, sh, depth) => {
      if (depth > maxDepth || n >= maxFiles) return;
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.isSymbolicLink() || SECRETISH.test(e.name)) continue;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) await go(join(dir, e.name), `${sh}/${e.name}`, depth + 1); continue; }
        if (!e.isFile() || n >= maxFiles) continue;
        n++; await visit(join(dir, e.name), `${sh}/${e.name}`, e.name);
      }
    };
    await go(startFull, shown, 0); return n;
  }
  const readText = async (full) => { const st = await fs.stat(full); if (st.size > 300_000) return null; const b = await fs.readFile(full); return b.includes(0) ? null : b.toString('utf8'); };

  return [
    { name: 'project_scan', description: 'Summarise a code folder: languages, size, biggest files, whether it has a README, tests, package file and licence, and TODO count.', risk: 'read',
      parameters: { type: 'object', properties: { path: str('Folder, e.g. "projects/my-app".') }, required: ['path'] },
      async run({ path }) {
        const { full, shown } = await files.safe(path, { exists: true });
        const langs = {}, big = []; let lines = 0, todos = 0; const names = new Set();
        const count = await walk(full, shown, async (f, sh, name) => {
          names.add(name.toLowerCase()); const ext = name.split('.').pop().toLowerCase(); const lang = LANG[ext]; if (!lang || lang === 'JSON' || lang === 'Markdown') return;
          const t = await readText(f); if (t === null) return; const l = t.split('\n').length; lines += l; langs[lang] = (langs[lang] || 0) + l; todos += findTodos(t).length; big.push({ path: sh, lines: l });
        });
        const has = (re) => [...names].some((n) => re.test(n));
        return { result: { files: count, codeLines: lines, languages: Object.entries(langs).sort((a, b) => b[1] - a[1]).map(([language, l]) => ({ language, lines: l })), biggestFiles: big.sort((a, b) => b.lines - a.lines).slice(0, 5),
          readme: has(/^readme/), licence: has(/^licen[sc]e/), tests: has(/test|spec/), packageFile: has(/^(package\.json|pyproject\.toml|requirements\.txt|pom\.xml|go\.mod|cargo\.toml|build\.gradle)$/), todos } };
      } },
    { name: 'code_search', description: 'Find where a word, function or text appears in the code of a folder. Shows file, line and the line itself.', risk: 'read',
      parameters: { type: 'object', properties: { path: str('Folder.'), query: str('Text to find (not a regex).'), ignore_case: { type: 'boolean' } }, required: ['path', 'query'] },
      async run({ path, query, ignore_case = true }) {
        const { full, shown } = await files.safe(path, { exists: true }); const q = ignore_case ? query.toLowerCase() : query; const hits = [];
        await walk(full, shown, async (f, sh, name) => {
          if (hits.length >= 40 || !LANG[name.split('.').pop().toLowerCase()]) return; const t = await readText(f); if (t === null) return;
          t.split('\n').forEach((line, i) => { if (hits.length < 40 && (ignore_case ? line.toLowerCase() : line).includes(q)) hits.push({ file: sh, line: i + 1, text: line.trim().slice(0, 160) }); });
        });
        return { result: wrap(shown, JSON.stringify(hits, null, 1)) };
      } },
    { name: 'file_outline', description: 'List the functions and classes in one source file, with line numbers, and any TODO notes.', risk: 'read',
      parameters: { type: 'object', properties: { path: str('File, e.g. "projects/app/src/main.js".') }, required: ['path'] },
      async run({ path }) { const { full, shown } = await files.safe(path, { exists: true }); const t = await readText(full); if (t === null) throw new Error('That file is too big or not text.'); return { result: wrap(shown, JSON.stringify({ ...codeOutline(t), todos: findTodos(t) }, null, 1)) }; } },
  ];
}
