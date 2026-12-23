# Preparing an Ordiff release

Keep builds local until a maintainer approves distribution. Record the commit, lockfiles, host, results and outstanding checks in the release notes.

## Compatibility policy

Use `MAJOR.MINOR.PATCH` and annotated `vMAJOR.MINOR.PATCH` tags. During 0.x, minor releases may change storage or MCP. From 1.0, patches fix bugs and minor versions may add optional fields or tools. Removing a supported tool or upgrade path, or changing required inputs or their meaning, requires a major release and migration instructions.

- Keep [stdio MCP](mcp.md) identifiers opaque. Capture IDs can change between versions. Published batch IDs remain valid until revocation or checkout data deletion.
- Ship the UI and local HTTP backend together. Reload older tabs after upgrades. Publishing without the exact preview digest returns a conflict.
- [Stop writers and back up before upgrading from 0.4.0](desktop.md#upgrade-from-040-and-roll-back). Preserve the app and WebKit store identifiers, port and data root. Downgrade with a matching backup even if schema numbers agree.
- Version new storage formats and supply an upgrade fixture and recovery steps. Leave unsupported newer schemas untouched.

## Candidate checklist

1. Review the diff, [changelog](../CHANGELOG.md), README and three screenshots. Align versions in `package.json`, both root entries in `package-lock.json`, the desktop entries in `src-tauri/{Cargo.toml,Cargo.lock,tauri.conf.json}` and the server identity in `server/mcp.js`.
2. In a clean checkout, run `npm ci`, `npm test`, `npm run build`, `npm audit --omit=dev` and `npm audit`. Investigate failures, advisories, large chunks and deprecations. Require green [CI](../.github/workflows/verify.yml). Keep CI read-only and free of release credentials and uploads.
3. On an idle Apple Silicon Mac, unset Apple signing and notarization variables. Run `npm run desktop:build`, `npm run desktop:verify` and `npm run desktop:benchmark` in order. Record [verification](development.md#verification) and [performance](development.md#performance-budgets) results. Rebuild after edits and repeat checks after any build or signature change.
4. Complete [native and accessibility checks](desktop.md#manual-validation) in a disposable account. Test fresh installation and a 0.4.0 upgrade with saved and unsent work. Flag checks pending hardware, credentials or human review.
5. Disclose the download’s signing status and link [source build instructions](desktop.md#build-and-install). For 1.0 distribution, use [Developer ID and notarization](#developer-id-and-notarization).

### 0.5.0 package verification

[Ordiff 0.5.0](https://github.com/Pittawat2542/ordiff/releases/tag/v0.5.0) shipped source and an ad-hoc signed Apple Silicon ZIP. Gatekeeper may block it.

On 2026-12-12, a clean install with Node 24.22.2 passed 141 core tests, 190 UI tests, strict type checks, production builds, both npm audits and three packaged tests. The extracted ZIP matched the tested app and passed strict signature verification. Warnings covered lazy PDF and ExcelJS chunks and deprecated `lodash.isequal` and `whatwg-encoding` dependencies.

Chromium checks covered both themes, five viewport widths, image comparison, Git metadata and drafts. Targeted axe-core 4.14.1 scans found no outstanding automated WCAG A/AA violations. WebKit verified saved line comments, cross-tab preview conflicts, focus and text swapping. Automated tests covered publication and revocation. Interactive publication, native windows, VoiceOver, sleep/wake and process-group energy remained unverified.

To reproduce the package, build the tag with clean npm settings and Rust’s `--remap-path-prefix` for home and checkout paths. Run `strip -S` only on the final app executable. Leave compiler plugins intact. Re-sign the app with `codesign --force --sign - --entitlements src-tauri/Entitlements.plist`. Repeat packaged verification and benchmarks. Archive with `ditto -c -k --sequesterRsrc --keepParent`, extract, verify with `codesign --verify --deep --strict` and compare against the tested bundle.

## Developer ID and notarization

[Install the Developer ID Application certificate and private key](https://v2.tauri.app/distribute/sign/macos/) in the signing Mac’s keychain. Keep credentials, profiles and keys out of Git and logs. Substitute the exact Keychain identity below.

```sh
security find-identity -v -p codesigning
APPLE_SIGNING_IDENTITY='Developer ID Application: Organization (TEAMID)' \
  npm run desktop:sign
```

[The signing script](../scripts/desktop-sign.mjs) clears child Apple credentials, checks authority, secure timestamp and hardened runtime on the app and Node, then runs packaged verification. Check Node startup and its JIT entitlement separately.

**Obtain explicit approval before submitting to Apple.** Configure the local [notarytool profile](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) as `ordiff-notary`. Submit a temporary ZIP of the signed app.

```sh
app=src-tauri/target/release/bundle/macos/Ordiff.app
stage="$(mktemp -d)"
ditto -c -k --sequesterRsrc --keepParent "$app" "$stage/submission.zip"
xcrun notarytool submit "$stage/submission.zip" \
  --keychain-profile ordiff-notary --wait
```

On rejection, retrieve the log with `xcrun notarytool log`. Only after **Accepted**, staple and verify the same app.

```sh
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=4 "$app"
npm run desktop:verify
```

## Release after approval

1. After stapling, create a fresh ZIP with `ditto -c -k --sequesterRsrc --keepParent`. Hash it with `shasum -a 256`. Check the extracted app with `codesign --verify --deep --strict` and `xcrun stapler validate`. Test Gatekeeper on first launch of the download in a fresh account.
2. **Obtain explicit approval for the release commit, annotated tag, push and external uploads.** Attach the verified ZIP, checksum, upgrade instructions, limitations and validation record. Confirm the public tag, assets and hashes.
3. For defects, document the affected version, direct users to the matching backup and issue a patch. Never rewrite a published tag.
