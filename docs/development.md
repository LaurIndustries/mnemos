# Development

Runtime bootstraps use shipped jiti to resolve TypeScript and `.js` source imports.
`npm run build` and `npm run typecheck` both run `tsc --noEmit`; there is no dist
artifact. Validate those runtime exports with `npm run test:package`, not just
successful typechecking. `npm run validate:release` runs types, unit/integration,
docs and packaged smoke, without requiring browsers. Run browser tests separately.
See [release checklist](release.md) for external host/platform gates.

## Local checks

```bash
# Node 22.19.0 or later, with platform-native optional dependencies
npm ci --include=optional
npm run typecheck
npm test

# Optional real-browser tests (install Chromium once):
npx playwright install chromium
npm run test:browser
```

To use an existing compatible Chromium binary, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Browser tests check search, filtering, directed relationship navigation and evidence, schema, refresh, narrow layouts, safe data rendering, and absence of external network requests.

Ontology editor tests cover shared registration and execution in Pi, OpenCode
and MCP, the explicit-request instruction, stale or concurrent edits, invalid
YAML, protected files, and writes that leave the database and daemon untouched.

Integration tests include replacement ontologies without default labels, custom scalar attributes/enums/constraints, transaction rollback on cancellation and rejection of the removed refresh route, additive compatibility, invalid YAML, daemon mismatches, and physical-schema rejection. Browser tests also cover custom labels, attributes, search and constraints. All graph tests use temporary databases. Integration tests cover persistence, all allowed edge pairs, invalid types, missing endpoints, directionality, idempotency, field preservation, deletion, parameter safety, concurrency, and cancellation. Shared-service tests race independent Node.js processes, verify a single owner and cross-session visibility, user-wide defaults, client-only shutdown, symlink identity, private API access, stale/crashed owner recovery, external-writer lock rejection, and explicitly configured test-only idle shutdown (production has no idle timeout). The ontology lives in `src/ontology.yaml`, validation/compatibility in `src/config.ts`, and derived schema helpers in `src/ontology.ts`; the Pi entry point is `src/index.ts`; native storage is in `src/store.ts`; the shared client and service are in `src/shared-store.ts` and `src/service.ts`.
