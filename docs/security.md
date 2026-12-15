# BetterTuta security

[App updates](#in-app-verification) · [Manual downloads](#verify-a-download) · [Plugin access](#what-a-plugin-can-access) · [Blocked versions](#blocked-plugin-versions)

## In-app verification

BetterTuta uses its built-in OpenPGP key to verify the signature on `latest.yml`, the list of desktop packages on GitHub Releases. It checks the download URL before offering an update. BetterTuta downloads the installer only after you choose **Download & Install**.

Before installation, BetterTuta verifies the manifest again and checks the file size and SHA-512 hash. On Linux it checks the AppImage architecture. On macOS it checks the app’s identity, version, supported architectures and code signature. If any check fails, installation stops. See [Troubleshooting](troubleshooting.md#an-app-update-fails).

## Verify a download

Use these steps for any [desktop download](../README.md#getting-started). Each package has its own SHA-512 hash in the signed manifest and its own GitHub build attestation.

**Windows portable ZIP.** Check the original ZIP against the `portable` entry before extracting it. The `files[0]` entry is for the EXE installer. Portable updates still require manual replacement.

1. Download the package, `latest.yml` and `latest.yml.asc` from the same release. Leave the files unchanged.
2. Verify the signature on `latest.yml` with the [BetterTuta release key](../src/main/release-public-key.asc). Confirm the key’s primary fingerprint through an independent source you trust.
3. Find the package’s filename in the verified manifest. Check the version, download URL, size in bytes (`size`) and Base64-encoded SHA-512 hash (`sha512`) against that entry. Stop if the signature fails or any value differs.

<details>
<summary>Commands for checking the signature and file</summary>

The primary fingerprint is `5171 6BF1 4EB7 9732 5E83 A852 20FB 5E58 7CFA 89E5`. If you already have the verified key in GnuPG, skip the import. Otherwise, download the raw key file as `release-public-key.asc`.

```sh
gpg --import release-public-key.asc
gpg --verify latest.yml.asc latest.yml
```

Check that the signature belongs to this key or its signing subkey. To print the size and hash with Node.js, replace the example filename with your download.

```sh
node -e "const fs=require('node:fs'),p=process.argv[1]; console.log(fs.statSync(p).size); fs.createReadStream(p).pipe(require('node:crypto').createHash('sha512')).setEncoding('base64').pipe(process.stdout)" BetterTuta-1.0.0-Windows-x64.exe
```

</details>

### Check the GitHub Actions build

This optional check shows which workflow built your package. Open the build provenance link for the exact file you downloaded in the release notes and compare the commit with `sourceCommit` in the signed manifest. To check your file with the [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify), substitute its filename below.

```sh
gh attestation verify BetterTuta-1.0.0-Windows-x64.exe --repo kiwinux/BetterTuta --signer-workflow kiwinux/BetterTuta/.github/workflows/desktop.yml
```

## What a plugin can access

Plugins run inside BetterTuta. The permissions shown in **Settings → BetterTuta** describe what the developer says a plugin uses. They do not limit what its code can do.

- A mail window plugin can read decrypted messages, change drafts and modify the controls you see.
- A worker plugin can change how Tuta processes messages in the background.
- A plugin with desktop access can read local files and run programs. A source transform can change Tuta code before it runs.

**Data not collected** means the developer declares that they collect no user data through the plugin. A plugin can still process data locally or send it to a service you choose. For example, OpenPGP uses your local GnuPG installation. If you enable online key lookup, the selected services can receive recipient addresses, including Bcc. Online lookup is off by default.

Maintainers manually review the source code of every plugin and update submitted to the public `BetterTuta-Plugins` repository. They reject submissions if the privacy disclosure omits or misrepresents how the code handles user data.

Review the [bundled plugins and their initial settings](user-guide.md#default-plugins). Install additional plugins only from sources you trust.

## Blocked plugin versions

Each desktop package includes the [bundled plugins](user-guide.md#default-plugins). Later [plugin updates](user-guide.md#update-plugins) come from the Git commit that published the catalog listing. The desktop release signature does not cover those updates.

BetterTuta checks the security block list at startup, hourly and before installing or updating a catalog plugin. Offline, it uses the last known list. Compatibility settings cannot override a security block.

If a version is blocked, open its details to read the reason. Follow any prompt to reload or restart, then install a fixed version when available.

[Report a vulnerability privately](../SECURITY.md)
