# Publishing to npm

Release from `main` after Firefox Provider CI passes and the packaged Provider attaches to a real Firefox instance. Update `package.json` to an unused version.

Run **Firefox Provider CI and publish** with the version from `package.json`. The workflow verifies and retains the archive. Select `publish` to use npm Trusted Publishing. The trusted publisher uses `mearlhq/provider-firefox` and `publish.yml`. Stable versions publish to `latest`; previews publish to `beta`.

New [npm trusted publisher configurations](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry) expire if they have no successful publish within two days. If the configuration expires, recreate it when the next release is ready.

Confirm the published npm version and archive integrity. Create the matching GitHub Release from the exact commit used by the workflow and attach its archive. If a publish attempt fails, check whether npm already accepted that version before retrying.
