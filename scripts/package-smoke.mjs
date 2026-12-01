// Pack without lifecycle recursion; prepack is independently exercised by npm pack.
import { mkdtemp, rm, writeFile, readFile, access } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkTarball } from './package-members.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(join(tmpdir(), 'kg-package-'));
function npm(args, cwd) {
  const cli = process.env.npm_execpath;
  const command = cli ? process.execPath : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const result = spawnSync(command, cli ? [cli, ...args] : args, { cwd, encoding: 'utf8', timeout: 240000, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr + result.stdout + (result.error ?? ''));
  return result.stdout;
}
try {
  if (process.argv.length > 3) throw new Error('Usage: npm run test:package -- [tarball]');
  const tarball = process.argv[2] ? resolve(process.argv[2]) :
    join(temp, JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', temp], root))[0].filename);
  checkTarball(tarball);
  await writeFile(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  npm(['install', '--omit=dev', '--include=optional', '--no-audit', '--no-fund', tarball], temp);
  const source = await import('node:fs/promises').then(fs => fs.readFile(join(root, 'scripts/package-smoke-worker.mjs'), 'utf8'));
  await writeFile(join(temp, 'smoke.mjs'), source);
  const result = spawnSync(process.execPath, ['smoke.mjs'], { cwd: temp, encoding: 'utf8', timeout: 90000, env: { ...process.env, MNEMOS_DB: join(temp, 'graph.lbug'), MNEMOS_ONTOLOGY: join(temp, 'node_modules/@laurindustries/mnemos/src/ontology.yaml'), MNEMOS_PORT: '0', MNEMOS_EXPLORER: '0', MNEMOS_SEMANTIC: undefined, XDG_CACHE_HOME: join(temp, 'cache') } });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr + (result.error ?? ''));
  console.log(result.stdout.trim());
  const cli = process.env.npm_execpath;
  const audit = spawnSync(cli ? process.execPath : (process.platform === 'win32' ? 'npm.cmd' : 'npm'), cli ? [cli, 'audit', '--json'] : ['audit', '--json'], { cwd: temp, encoding: 'utf8' });
  const report = JSON.parse(audit.stdout);
  console.log('Production audit:', JSON.stringify(report.metadata.vulnerabilities));
  if (process.env.KG_PACKAGE_AUDIT_OUTPUT) await writeFile(process.env.KG_PACKAGE_AUDIT_OUTPUT, audit.stdout);
  if (report.metadata.vulnerabilities.high || report.metadata.vulnerabilities.critical) throw new Error('High/critical production audit blocker');
} finally {
  // Recover our isolated owner even if the worker timed out before its finally.
  const descriptor = join(temp, 'graph.lbug.service.json');
  let endpoint;
  try { endpoint = JSON.parse(await readFile(descriptor, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (endpoint) {
    try { process.kill(endpoint.pid, 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    let stopped = false;
    for (let i = 0; i < 200; i++) {
      try { await access(descriptor); } catch { stopped = true; break; }
      await delay(25);
    }
    if (!stopped) throw new Error(`Isolated owner did not stop; retained files at ${temp}`);
  }
  await rm(temp, { recursive: true, force: true });
}
