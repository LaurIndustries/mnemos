# Maintainer release checklist

The npm package is `@laurindustries/mnemos`. Confirm npm scope access,
publication authorization, and the rights to publish the MIT-licensed source and
bundled assets before releasing. Dependencies retain their own licenses.

## Release gates

- [x] Set npm repository, homepage, and issue tracker metadata for
  [LaurIndustries/mnemos](https://github.com/LaurIndustries/mnemos).
- [ ] Verify `.github/workflows/ci.yml` passes in GitHub. It checks Node 22.19.0
  and 24 on Linux x64.
- [ ] Run `npm ci --include=optional`, `npm run validate:release`, and
  `npm run test:browser` with Chromium installed. Run `npm pack` with lifecycle
  scripts enabled and inspect the archive for credentials, user paths, database
  files, and unexpected contents.
- [ ] Complete host acceptance for the final tarball: invoke `knowledge_graph`
  in real OpenCode 2 and Pi sessions, then check cancellation and cleanup.
  Local path loading and adapter-level tests do not cover those host events.
- [ ] Verify each pinned npm install in a clean profile as part of the release smoke check.
- [ ] Review current production and development audits and record an explicit
  decision on any advisories. Verify npm ownership and authorization before
  creating the release or publishing.

No package install hook runs browsers or tests. `prepack` runs type and docs
checks. Prepack checks the file inventory against `scripts/package-members.mjs`.
The package smoke also checks the actual tarball before installation (requires
`tar`), including when the tarball is supplied as an argument.
`npm run test:package` packs with `--ignore-scripts` to avoid lifecycle
recursion, installs a fresh production consumer with optional natives, exercises
exports and bins, and audits the result. It shuts down its isolated owner and
removes temporary files. Set `KG_PACKAGE_AUDIT_OUTPUT` to retain the report.

## Publish from GitHub Actions

1. In npm Trusted Publishing, configure the GitHub repository
   `LaurIndustries/mnemos` and the exact workflow filename `publish.yaml`.
   Allow direct `npm publish`; this workflow does not use a stored token.
2. Set the new version in `package.json` and `package-lock.json`, update the
   install examples and changelog, and push the reviewed release commit.
3. Publish a stable GitHub Release with a tag matching the manifest, such as
   `v0.9.0` for `0.9.0`. Drafts, prereleases, and ordinary pushes do not publish.
   The workflow runs checks, packs the tagged checkout, then publishes that
   artifact from a separate OIDC-enabled job.
4. Check the workflow conclusion and confirm the version with
   `npm view @laurindustries/mnemos@0.9.0 version`. A GitHub Release can exist
   even if the npm job fails. If npm has accepted the version, do not try to
   overwrite it; use a new patch version for corrections.

## Dependency and compatibility notes

- The OpenCode adapter is type-checked against `@opencode/plugin` 2.4.3. Its
  native plugin descriptor does not need an SDK copy at runtime. Pi loads the
  same JSON Schema as the other adapters, without a bundled TypeBox copy.
- The 0.8.0 audit found **zero production advisories**. The full development
  tree had 14 moderate and three high advisories; those dependencies are not
  present in a clean production consumer, so they did not block 0.8.0. The
  repository overrides `cross-spawn` to 7.1.2 to replace the SDKs' vulnerable
  pin. Re-run both audits for every release; these counts describe 0.8.0 only.
- Starting with 0.8.0, Mnemos installs LadybugDB 0.22.3 directly from its
  official optional platform packages. This keeps the same engine and removes
  the automatic source-build toolchain (including `cmake-js` and `tar`) from
  production installs. Release validation checks the isolated consumer uses
  the intended native version and that the toolchain is absent.
- The explorer is on by default and loopback-only. Use
  `MNEMOS_EXPLORER=0 knowledge-graph service start` to disable it. When enabled,
  the owner serves unauthenticated pages and graph snapshots until stopped.
  Updating a client alone cannot change a running owner's settings.
  See [operations](operations.md).
- Publish CI installs and smoke-tests the exact tarball it uploads.
- Linux x64 is the automated release target. Other upstream native binaries are
  listed in the [installation guide](getting-started.md#install-from-npm). Their
  availability does not establish full host compatibility. Keep optional
  dependencies enabled. Bun needs Node
  on PATH (or `MNEMOS_NODE`) for the database owner.

## Local release evidence

[Mnemos 0.8.0](https://github.com/LaurIndustries/mnemos/releases/tag/v0.8.0)
was published to [npm](https://www.npmjs.com/package/@laurindustries/mnemos/v/0.8.0).
These results apply to that release; re-run the gates on the next candidate.

- [Release CI](https://github.com/LaurIndustries/mnemos/actions/runs/46841508986)
  passed on Linux x64 with Node 22.19.0 and 24, including 73 Node tests, eight
  Chromium tests, docs checks, and package smoke.
- The candidate tarball was installed in isolated Pi 1.6.1 and OpenCode 2.4.1
  profiles. Both hosts invoked `knowledge_graph`, cancelled an in-flight
  request, and left the shared owner usable after exit. The model responses
  were deterministic fixtures; no external model provider was needed.
- The [publish workflow](https://github.com/LaurIndustries/mnemos/actions/runs/46841991037)
  smoke-tested and audited the exact tarball it published. Public registry
  verification confirmed `0.8.0` as `latest`.

See [development](development.md) for test coverage and [operations](operations.md)
for deployment and data-safety limits. Publication, Git initialization, remote
provisioning, commits, and pushes require separate authorization.
