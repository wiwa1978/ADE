# Platform alignment

This repository is the source of truth for the platform. Each product (WattsInsight, TMRW-Cloud and later ones) carries the same platform files and adds its own features through product hooks.

## Which files the boilerplate owns

`platform.json` sorts every file in this repository into one of three groups:

| Group | Rule in a product |
|---|---|
| Platform files (everything not listed below) | Identical to the boilerplate |
| `productHooks` | May differ or be absent: composition, translations, landing page, branding, package manifests, workflows, infra |
| `boilerplateOnly` | Not carried by products: foundation tooling, reviews, design notes |

Files that exist only in a product (its own packages, features and docs) are not checked.

## Checking a product

From the product's root:

```bash
bun run check:platform-drift
```

It fetches the boilerplate's `main` into the product's git object store (no extra checkout), reads `platform.json` from there, and compares the product's working tree with it. Options:

- `--boilerplate <url or path>` and `--ref <branch>` compare with another copy or branch, for example a local checkout before it is pushed.
- `--json` prints the report as JSON.
- `--strict` exits with status 1 unless the product is aligned.

## Dependencies

The check also compares **what each product's `bun.lock` resolves** for every dependency and override the boilerplate declares (hoisted versions only; a product's own packages are ignored). Declared ranges can match while lockfiles resolve differently, which is how Better Auth ended up on 1.7.21 in the products and 1.7.22 in the boilerplate, so the boilerplate pins security-critical packages exactly (Better Auth, Hono) and keeps transitive advisories fixed through exact `overrides`.

To align a product: set the same exact versions in its `package.json` files, run `bunx bun@1.3.9 install`, and run its tests. A product that must stay on another version lists the package in `platform-exceptions.json` with a reason:

```json
{
  "files": {},
  "dependencies": {
    "vite": "WattsInsight builds its web app on Vite 8."
  }
}
```

A dependency exception that no longer matches a difference is reported, like a file exception.

## Deliberate differences

A product lists the platform files it deliberately keeps different in `platform-exceptions.json`, with a reason for each:

```json
{
  "files": {
    "packages/platform-db/drizzle/**": "WattsInsight's production database has its own migration history."
  }
}
```

An exception that no longer matches a differing file is reported, so the list shrinks as differences are resolved.

## Resolving a difference

For each file the check reports, choose one:

1. Take the boilerplate version, when the product's copy is simply behind.
2. Move the change into the boilerplate, when it is an improvement every product should have, then sync it to the other products.
3. Turn it into a product hook, when products legitimately need different behaviour: add a composition point in the boilerplate and list it in `productHooks`.
4. Declare it in `platform-exceptions.json`, only when none of the above fits yet.
