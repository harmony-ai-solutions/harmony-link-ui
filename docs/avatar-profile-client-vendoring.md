# Vendoring `@soulbitsai/avatar-profile-client`

The avatar management surfaces (avatar feature phase 4-2) talk to the engine
through the shared, framework-free `@soulbitsai/avatar-profile-client` package:
the typed REST client, the expression-set editor model (validation, core-9
locking, undo) and the plaintext-gating authoring helpers. The package is not
published yet, so this repo consumes its **built `dist/`** through a `file:`
dependency, exactly like `@soulbitsai/avatar-stage`:

```json
"@soulbitsai/avatar-profile-client": "file:./vendor/@soulbitsai/avatar-profile-client"
```

```
frontend/vendor/@soulbitsai/avatar-profile-client/
├── package.json        # publish-relevant fields only (see below)
├── dist/               # the built ESM + CJS bundles + type declarations
├── README.md
├── LICENSE
└── SYNCED-FROM.json    # {name, version, gitSha, date, source, rebuilt}
```

`vendor/` **is committed**. The `dist/` negation in `frontend/.gitignore` exists
because the generic `dist/` rule would otherwise hide the one build output we
actually ship:

```gitignore
dist/
!vendor/@soulbitsai/avatar-profile-client/dist/
```

## Sync flow

The only supported way to refresh the copy is the sync script (Node, no
dependencies). It mirrors `sync-avatar-stage.mjs`:

```powershell
cd frontend

# Rebuild in the sibling checkout, then copy (default)
node scripts/sync-avatar-profile-client.mjs

# Copy the dist that is already there (no build)
node scripts/sync-avatar-profile-client.mjs --copy

# Use a different checkout
$env:AVATAR_PROFILE_CLIENT_DIR = "C:\path\to\avatar-profile-client"; node scripts/sync-avatar-profile-client.mjs
```

Source checkout resolution: `$env:AVATAR_PROFILE_CLIENT_DIR`, else
`../../../SoulbitsAI/avatar-profile-client` (the sibling of the engine repo on
the standard Go source layout). The npm script is
`npm run sync:avatar-profile-client`.

Then:

```powershell
& "C:\Program Files\nodejs\npm.cmd" install   # only when the dependency path/version changed
& "C:\Program Files\nodejs\npm.cmd" test
& "C:\Program Files\nodejs\npm.cmd" run build
```

Commit the refreshed `vendor/@soulbitsai/avatar-profile-client/` (including
`SYNCED-FROM.json`) together with any `package.json` / `package-lock.json`
change. `SYNCED-FROM.json` is how a reviewer sees which checkout produced the
committed bytes.

## Why the vendored `package.json` is pruned

`file:` dependencies expose their `package.json` to npm's resolver. A verbatim
copy of the source manifest carries the package's `devDependencies`
(tsup, typescript, vitest), which npm then resolves into **our** tree. The sync
script rewrites the vendored manifest without `devDependencies`, `scripts` and
`files`; everything runtime-relevant (`exports`, `sideEffects`, `main`, `module`,
`types`, `engines`, `license`) is preserved.

## What the host imports

| import | purpose |
| --- | --- |
| `@soulbitsai/avatar-profile-client` | `createAvatarClient` + `createFetchTransport` (library/appearance/entity REST), `AvatarClientError` + `REJECT_REASON_CODES`, the expression-set editor model (`createEditorState`, `addEntry`, `toggleHidden`, `serialize`, …) and the gating helpers (`lintGatingText`, `GATING_TEXT_MAX_LENGTH`) |

The rules are **never** re-implemented here:
`src/services/avatar/avatarProfileService.js` is the only wrapper, and
`src/utils/avatarExpressionUtils.js` / `src/utils/avatarBindingUtils.js`
delegate to the package's model instead of duplicating validation.

## When the package is published

Replace the `file:` dependency with the registry version, delete `vendor/`, the
sync script and this document, and re-run `npm install`. Nothing in `src/`
imports the vendor path directly — only the package name — so no source change
is required.
