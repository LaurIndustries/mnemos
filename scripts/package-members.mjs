// Review every membership change explicitly; npm's directory entries alone
// can include untracked and Git-ignored files.
import { deepStrictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const expected = `
CHANGELOG.md
LICENSE
README.md
docs/README.md
docs/assets/mnemos-readme.svg
docs/assets/mnemos-social-preview.png
docs/branding.md
docs/cli.md
docs/development.md
docs/feature-overview.md
docs/getting-started.md
docs/mcp.md
docs/ontology.md
docs/operations.md
docs/release.md
docs/relocation.md
examples/ontology.extended.yaml
package.json
scripts/check-docs.mjs
scripts/cli.mjs
scripts/mcp.mjs
scripts/package-members.mjs
scripts/package-smoke-worker.mjs
scripts/package-smoke.mjs
src/api.ts
src/cli.ts
src/config.ts
src/core-bootstrap.mjs
src/embeddings.ts
src/env.ts
src/explorer.ts
src/index.ts
src/ladybug.ts
src/legacy-v5.json
src/mcp.ts
src/ontology.ts
src/ontology.yaml
src/opencode-bootstrap.mjs
src/opencode.ts
src/paths.ts
src/semantic-search.ts
src/service-bootstrap.mjs
src/service-control.ts
src/service-protocol.ts
src/service.ts
src/shared-store.ts
src/store.ts
src/tool-contract.ts
src/web/app.js
src/web/graph-view.js
src/web/index.html
src/web/investigation-data.js
src/web/investigation-graph.js
src/web/investigation.css
src/web/investigation.js
src/web/mnemos-icon-32.png
src/web/mnemos-icon.svg
src/web/mnemos-logo.svg
src/web/style.css
src/web/theme.css
src/web/theme.js
`.trim().split('\n').map(file => `package/${file}`).sort();

function check(entries) {
  deepStrictEqual(entries.sort(), expected, 'Unexpected npm tarball membership; review the package allowlist');
}

export function checkTarball(tarball) {
  const listing = execFileSync('tar', ['-tzf', resolve(tarball)], { encoding: 'utf8', timeout: 30_000 });
  check(listing.replace(/\r?\n$/, '').split(/\r?\n/));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2]) checkTarball(process.argv[2]);
  else {
    // Only called by npm prepack. Suppress nested lifecycle hooks.
    const json = execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts', '--dry-run', '--json'], { encoding: 'utf8', timeout: 30_000 });
    check(JSON.parse(json)[0].files.map(({ path }) => `package/${path}`));
  }
}
