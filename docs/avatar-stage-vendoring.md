# Vendoring `@soulbitsai/avatar-stage`

The desktop avatar stage (avatar feature phase 3-2) is rendered in-page by the
shared, framework-free `@soulbitsai/avatar-stage` package. That package is not
published yet (npm wiring is a later step), so this repo consumes its **built
`dist/`** through a `file:` dependency:

```json
"@soulbitsai/avatar-stage": "file:./vendor/@soulbitsai/avatar-stage"
```

```
frontend/vendor/@soulbitsai/avatar-stage/
├── package.json        # publish-relevant fields only (see below)
├── dist/               # the built ESM + CJS bundles + type declarations
│   └── adapters/       # sheet + rive entry points (phase 6-2)
├── README.md
├── LICENSE
└── SYNCED-FROM.json    # {name, version, gitSha, date, source, rebuilt}
```

`vendor/` **is committed**. The `dist/` negation in `frontend/.gitignore` exists
because the generic `dist/` rule would otherwise hide the one build output we
actually ship:

```gitignore
dist/
!vendor/@soulbitsai/avatar-stage/dist/
```

## Sync flow

The only supported way to refresh the copy is the sync script (Node, no
dependencies):

```powershell
cd frontend

# Rebuild in the sibling checkout, then copy (default)
node scripts/sync-avatar-stage.mjs

# Copy the dist that is already there (no build; for a CI box without the
# package's toolchain or when you only want to re-copy)
node scripts/sync-avatar-stage.mjs --copy

# Use a different checkout
$env:AVATAR_STAGE_DIR = "C:\path\to\avatar-stage"; node scripts/sync-avatar-stage.mjs
```

Source checkout resolution: `$env:AVATAR_STAGE_DIR`, else
`../../../SoulbitsAI/avatar-stage` (the sibling of the engine repo on the
standard Go source layout).

Then:

```powershell
& "C:\Program Files\nodejs\npm.cmd" install   # only when the dependency path/version changed
& "C:\Program Files\nodejs\npm.cmd" test
& "C:\Program Files\nodejs\npm.cmd" run build
```

Commit the refreshed `vendor/@soulbitsai/avatar-stage/` (including
`SYNCED-FROM.json`) together with any `package.json` / `package-lock.json`
change. `SYNCED-FROM.json` is how a reviewer sees which checkout produced the
committed bytes.

## Why the vendored `package.json` is pruned

`file:` dependencies expose their `package.json` to npm's resolver. A verbatim
copy of the source manifest carries the package's `devDependencies`
(tsup, vitest, jsdom, …), which npm then resolves into **our** tree — ~100
unrelated packages and a two-thousand-line `package-lock.json` diff. The sync
script rewrites the vendored manifest without `devDependencies`, `scripts` and
`files`; everything runtime-relevant (`exports`, `sideEffects`, `main`, `module`,
`types`, `engines`, `license`) is preserved.

## What the host imports

| import | purpose |
| --- | --- |
| `@soulbitsai/avatar-stage` | `createStage`, the mode contract (`resolveStageMode`, `stageTransitionAction`, `resolveModeSwitcher`, `CAPABILITY_FLAGS`), reducer + adapter registry |
| `@soulbitsai/avatar-stage/adapters/sheet` | side-effect registration of the `sheet` variant (imported by the stage host) |
| `@soulbitsai/avatar-stage/testdata` | shared conformance tables (`MODE_RESOLUTION_CASES`, `STAGE_TRANSITION_CASES`, `MODE_SWITCHER_CASES`, `CAPABILITY_FLAG_SNAPSHOT`) used by `src/store/avatarStageStore.test.js` |

The mode rules are **never** re-implemented here: `src/store/avatarStageUtils.js`
delegates to the shared resolver, transition table and dock rules, so desktop and
the RN app cannot drift.

## When the package is published

Replace the `file:` dependency with the registry version, delete `vendor/`, the
sync script and this document, and re-run `npm install`. Nothing in
`src/` imports the vendor path directly — only the package name — so no source
change is required.
