// Copied into an isolated consumer directory; imports resolve only its dependencies.
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import plugin from '@laurindustries/mnemos';
import { GraphClient } from '@laurindustries/mnemos/core';
const require = createRequire(import.meta.url);
assert.throws(() => require.resolve('@earendil-works/pi-coding-agent'));
assert.equal(typeof GraphClient, 'function');
assert.throws(() => require.resolve('@opencode/plugin'));
assert.throws(() => require.resolve('typebox'));
// Inspect the exact clean install, not packages visible on ancestor/global
// Node resolution paths (which may contain a development-only tar).
const consumerLock = JSON.parse(await readFile('package-lock.json', 'utf8'));
assert.deepEqual(Object.keys(consumerLock.packages).filter(path => /(?:^|\/)node_modules\/(?:@ladybugdb\/core|cmake-js|tar)$/.test(path)), []);
assert.equal(require(`@ladybugdb/core-${process.platform}-${process.arch}`).VERSION, '0.22.3');
assert.equal(typeof (await import('onnxruntime-web/wasm')).InferenceSession.create, 'function');
assert.equal(typeof (await import('@huggingface/tokenizers')).Tokenizer, 'function');
const base = 'node_modules/@laurindustries/mnemos/';
for (const file of ['src/ontology.yaml', 'src/legacy-v5.json', 'src/web/app.js', 'src/web/graph-view.js', 'src/web/index.html', 'src/web/style.css', 'src/web/mnemos-logo.svg', 'src/web/mnemos-icon.svg', 'src/web/mnemos-icon-32.png', 'docs/assets/mnemos-readme.svg', 'LICENSE', 'CHANGELOG.md', 'docs/release.md', 'examples/ontology.extended.yaml']) await access(base + file);
const meta = JSON.parse(await readFile(base + 'package.json', 'utf8'));
assert.deepEqual(Object.keys(meta.bin).sort(), ['knowledge-graph', 'knowledge-graph-mcp']);
function launcher(name, args = []) {
  return process.platform === 'win32'
    ? { command: 'cmd.exe', args: ['/d', '/c', `node_modules\\.bin\\${name}.cmd`, ...args] }
    : { command: resolve('node_modules/.bin', name), args };
}
function cliResult(...args) {
  const bin = launcher('knowledge-graph', args);
  return spawnSync(bin.command, bin.args, { encoding: 'utf8', timeout: 30000 });
}
function cli(...args) {
  const result = cliResult(...args);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout;
}
assert.match(cli('--help'), /Usage:/);
assert.ok(JSON.parse(cli('schema')).entities.Project);
const offline = cliResult('search');
assert.equal(offline.status, 1, offline.stderr);
assert.match(JSON.parse(offline.stderr).error, /knowledge-graph service start/);
await assert.rejects(access(process.env.MNEMOS_DB), { code: 'ENOENT' });
await assert.rejects(access(process.env.MNEMOS_DB + '.service.json'), { code: 'ENOENT' });
const registeredTools = new Map();
const cleanup = await plugin.setup({ location: { directory: process.cwd() }, tool: { transform(fn) { fn({ add(value) { registeredTools.set(value.name, value); } }); } } });
const registered = registeredTools.get('knowledge_graph');
assert.deepEqual([...registeredTools.keys()], ['knowledge_graph']);
const transport = new StdioClientTransport({ ...launcher('knowledge-graph-mcp'), env: { ...process.env }, stderr: 'pipe' });
const client = new Client({ name: 'package-smoke', version: '1' });
const descriptor = process.env.MNEMOS_DB + '.service.json';
async function stopOwner() {
  let endpoint;
  try { endpoint = JSON.parse(await readFile(descriptor, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!endpoint) return;
  process.kill(endpoint.pid, 'SIGTERM');
  for (let i = 0; i < 200; i++) {
    try { await access(descriptor); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    await delay(25);
  }
  assert.fail('isolated owner must stop before temporary files are removed');
}
try {
  const started = JSON.parse(cli('service', 'start'));
  assert.equal(started.state, 'running');
  assert.equal(started.semantic, true);
  assert.deepEqual(JSON.parse(cli('service', 'status')), started);
  const sidecar = process.env.MNEMOS_DB + '.ontology.yaml';
  const ontology = await readFile(base + 'src/ontology.yaml', 'utf8');
  assert.equal(await readFile(sidecar, 'utf8'), ontology);
  const created = await registered.execute({ action: 'upsert_entity', id: 'smoke', entity_type: 'Project', name: 'Smoke' }, { signal: new AbortController().signal });
  assert.equal(JSON.parse(created.content[0].text).name, 'Smoke');
  await client.connect(transport);
  assert.equal(client.getServerVersion()?.version, meta.version);
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.find(t => t.name === 'knowledge_graph').inputSchema, registered.input);
  assert.deepEqual(tools.tools.map(tool => tool.name), ['knowledge_graph']);
  const result = await client.callTool({ name: 'knowledge_graph', arguments: { action: 'get', id: 'smoke' } });
  assert.equal(JSON.parse(result.content[0].text).name, 'Smoke');
  // Empty filtered search checks installed wiring without downloading model weights.
  assert.deepEqual(JSON.parse(cli('semantic-search', '--query', 'a search', '--entity-type', 'Repo')), { matches: [], limit: 20 });
  await assert.rejects(access(process.env.XDG_CACHE_HOME), { code: 'ENOENT' });

  const endpoint = JSON.parse(await readFile(process.env.MNEMOS_DB + '.service.json', 'utf8'));
  const page = await fetch(`http://127.0.0.1:${endpoint.port}/`);
  assert.equal(page.status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${endpoint.port}/api/graph`)).status, 404);
  for (const asset of ['sigma.js', 'graphology.js', 'graph-view.js', 'investigation-data.js', 'overview.html']) {
    assert.equal((await fetch(`http://127.0.0.1:${endpoint.port}/${asset}`)).status, 404);
  }

  if (process.platform === 'linux') assert.equal(JSON.parse(cli('service', 'stop')).stopped, true);
  else await stopOwner();
  delete process.env.MNEMOS_EXPLORER;
  assert.equal(JSON.parse(cli('service', 'start')).explorer, true);
  process.env.MNEMOS_EXPLORER = '0';
  const url = cli('explorer', '--url').trim();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const get = async (path) => {
    const response = await fetch(new URL(path, url));
    assert.equal(response.status, 200, path);
    return response;
  };
  assert.match(await (await get('')).text(), /Mnemos · Knowledge Graph[\s\S]*investigation\.js/);
  assert.match(await (await get('overview.html')).text(), /Mnemos · Knowledge Graph[\s\S]*graph-view\.js/);
  for (const asset of ['investigation.js', 'investigation-data.js', 'investigation-graph.js', 'investigation.css']) {
    assert.ok((await (await get(asset)).text()).length > 100);
  }
  for (const asset of ['sigma.js', 'graphology.js']) {
    const bundle = await get(asset);
    assert.match(bundle.headers.get('content-type'), /javascript/);
    assert.ok((await bundle.text()).length > 10_000);
  }
  const graph = await (await get('api/graph')).json();
  assert.deepEqual(graph.nodes.map(node => node.id), ['smoke']);
} finally {
  await client.close();
  if (typeof cleanup === 'function') await cleanup();
  await stopOwner();
}
console.log('Production tarball smoke passed: no host SDKs, core/OpenCode exports, all bins, MCP initialize/list/call, YAML/web assets and disabled/default-on explorer');
