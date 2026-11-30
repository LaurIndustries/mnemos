import { readFile, readdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = ['README.md', 'CHANGELOG.md', ...(await readdir(resolve(root, 'docs'))).filter(x => x.endsWith('.md')).map(x => `docs/${x}`)];
for (const file of files) {
  const text = await readFile(resolve(root, file), 'utf8');
  if (file === 'README.md' && text.split('\n').length > 160) throw new Error('README length exceeds 160 lines');
  if (/\/home\/(?!me\/)[\w.-]+\//.test(text)) throw new Error(`Use a placeholder home path in ${file}`);
  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|mailto:)/.test(target)) continue;
    const [path, anchor] = target.split('#');
    const destination = path ? resolve(dirname(resolve(root, file)), path) : resolve(root, file);
    await access(destination);
    if (anchor && destination.endsWith('.md')) {
      const headings = (await readFile(destination, 'utf8')).matchAll(/^#{1,6}\s+(.+)$/gm);
      const ids = [...headings].map(x => x[1].toLowerCase().replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/\s/g, '-'));
      if (!ids.includes(anchor)) throw new Error(`Missing anchor ${target} in ${file}`);
    }
  }
}
console.error(`Documentation links checked: ${files.length} files`);
