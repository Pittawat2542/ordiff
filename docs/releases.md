# Preparing an Ordiff release

[Ordiff 0.5.0](https://github.com/Pittawat2542/ordiff/releases/tag/v0.5.0) continues the 0.x series with a source release and an ad-hoc signed Apple Silicon ZIP. Keep builds local until a maintainer authorizes distribution. The [candidate checklist](#candidate-checklist) applies to source builds and Apple Silicon packages. Record the commit, lockfiles, host, results and outstanding checks with the release notes.

## Compatibility policy

Ordiff uses `MAJOR.MINOR.PATCH` and annotated `vMAJOR.MINOR.PATCH` tags. During 0.x a minor release may change storage or MCP. Starting at 1.0, patch releases fix bugs and minor releases may add optional MCP fields or tools. Removing a supported tool, changing required inputs or their meaning, or dropping a supported upgrade path requires a major release and migration instructions.

- The supported integration is the [local stdio MCP interface](mcp.md). Treat identifiers as opaque. Never compute them from paths or assume two versions of Git capture will produce identical IDs. Existing published batch IDs remain usable until revoked or the checkout's review data is deleted.
- Upgrade from 0.4.0 in place with a stopped backend and a complete [data backup](desktop.md#upgrade-from-040-and-roll-back). Preserve the app identifier, WebKit store identifier, port and data root. A new storage format needs its own version, an upgrade fixture and a recovery procedure. Newer, unsupported schemas must remain untouched.
- The React UI and HTTP backend ship together. The HTTP routes are local implementation details. Reload old tabs after upgrading. In particular, publishing now requires the exact preview digest. A client sending only comment IDs and a general-instructions flag receives a conflict.
- Use a matching backup for a downgrade. Older builds can misinterpret newer diffs even when the files have the same schema number.

## Candidate checklist

1. Review the diff and changelog. At the release commit, align `package.json`, both root versions in `package-lock.json`, the desktop package in `src-tauri/Cargo.toml` and `Cargo.lock`, `src-tauri/tauri.conf.json`, and the MCP server identity in `server/mcp.js`. Verify the README and the three screenshots against this UI. Leave the previous tag intact.
2. Use a clean checkout and run `npm ci`, `npm test`, `npm run build`, `npm audit --omit=dev` and `npm audit`. The production build runs strict TypeScript checks. Investigate advisories, failed tests, large chunks and deprecations.
3. Confirm [Verify Ordiff](../.github/workflows/verify.yml) is green on the candidate. Pull requests and main pushes run tests, type checking, production builds and npm audits on Linux, plus an ad-hoc build and bundle tests on an [ARM64 macOS runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). CI has read-only repository access and no release credentials or upload step.
4. On Apple Silicon, run `npm run desktop:build`, `npm run desktop:verify`, then `npm run desktop:benchmark`. Verification compares packaged resources to the checkout and current dist, stages an update in a temporary directory, checks signatures and exercises Git, MCP, offline handoffs, restart and shutdown. Always rebuild after source edits. Record [performance results](development.md#performance-budgets) on a quiet machine.
5. Exercise the [native and accessibility checklist](desktop.md#manual-validation) in a disposable macOS account. Check a fresh install and a 0.4.0 upgrade with saved and unsent work. Record which checks need a person, actual hardware or credentials. Recheck any changed artifacts.
6. Use the Developer ID and notarization process below for 1.0 distribution. The 0.5.0 download uses an ad-hoc signature and may be blocked by Gatekeeper. Keep the source build instructions available and disclose the signing status of the actual download.

### 0.5.0 package verification

Build from the tagged source with a clean npm configuration. The 0.5.0 build remapped the home and checkout paths using Rust's `--remap-path-prefix`. Before archiving, strip debug symbols only from the final app executable with `strip -S`, then reapply the ad-hoc signature to the app with `codesign --force --sign - --entitlements src-tauri/Entitlements.plist`. Keep compiler plugins unmodified. Rerun packaged verification and benchmarks, then archive with `ditto -c -k --sequesterRsrc --keepParent`. Verify the extracted app with `codesign --verify --deep --strict` and compare its contents with the tested bundle.

## Developer ID and notarization

The default desktop build uses the ad-hoc identity `-`. For local verification, keep Apple signing and notarization variables unset. The [Tauri macOS signing guide](https://v2.tauri.app/distribute/sign/macos/) describes the certificate and keychain setup. Install the Developer ID Application certificate and private key in the signing Mac's keychain. Keep keys, profiles and credentials out of Git and CI logs.

```sh
security find-identity -v -p codesigning
APPLE_SIGNING_IDENTITY='Developer ID Application: Organization (TEAMID)' npm run desktop:sign
```

Use the exact identity shown by Keychain. The signing command supplies a hardened-runtime Tauri configuration, removes Apple credential variables from child processes and checks the authority, timestamp and runtime on the app and its bundled Node executable. It runs packaged verification. Check Node startup and the JIT entitlement on the signed build. Signing alone does not establish notarization.

**External submission requires explicit approval.** Configure a local `notarytool` keychain profile named `ordiff-notary` using Apple's [notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow). After authorization, create a temporary archive of the signed app and submit it to Apple.

```sh
app=src-tauri/target/release/bundle/macos/Ordiff.app
stage="$(mktemp -d)"
ditto -c -k --sequesterRsrc --keepParent "$app" "$stage/submission.zip"
xcrun notarytool submit "$stage/submission.zip" --keychain-profile ordiff-notary --wait
```

Proceed only on **Accepted**. Retrieve the submission log with `xcrun notarytool log` if rejected. Staple the ticket to the very same app, then check it again.

```sh
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=4 "$app"
npm run desktop:verify
```

## Release after approval

Create a fresh ZIP **after** stapling. Archive with `ditto -c -k --sequesterRsrc --keepParent`, calculate the SHA-256 with `shasum -a 256` and verify an extracted copy with `codesign --verify --deep --strict` and `xcrun stapler validate`. Test first launch of the downloaded artifact under Gatekeeper in a fresh account. A build or signature change invalidates previous verification.

Obtain explicit approval for the release commit, annotated tag, push and external uploads. Attach the verified ZIP, checksum, upgrade guidance, limitations and validation record to the matching release. Confirm the public tag, assets and hashes. If a published artifact is defective, document the affected version, direct users to the matching backup and issue a new patch without rewriting the old tag.
