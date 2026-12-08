# Publishing to npm

Release from `main` after Firefox Provider CI passes and the packaged Provider attaches to a real Firefox instance. Update `package.json` to an unused version.

Commit each stable major or minor version bump (`X.Y.0`) separately as `chore: v<version>`. Match the version in `package.json`. Include patch and beta version bumps in the corresponding change commit.

Run **Firefox Provider CI and publish** with the version from `package.json`. The workflow verifies and retains the archive. Select `publish` to use npm Trusted Publishing. The trusted publisher uses `mearlhq/provider-firefox` and `publish.yml`. Stable versions publish to `latest`; previews publish to `beta`.

New [npm trusted publisher configurations](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry) expire if they have no successful publish within two days. If the configuration expires, recreate it when the next release is ready.

Confirm the published npm version and archive integrity. Create the matching GitHub Release from the exact commit used by the workflow and attach its archive. If publication fails, rerun the failed publish job with the original Actions artifact. The workflow accepts an existing npm version when its integrity matches the verified archive.
