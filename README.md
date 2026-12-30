<h1 align="center">Shopify Migration Manager</h1>

<p align="center">
  Prepare messy product exports for a clean Shopify import, entirely on your own machine.
</p>

<p align="center">
  <img alt="Node" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-Prisma%207-003B57?logo=sqlite&logoColor=white">
  <img alt="Status" src="https://img.shields.io/badge/status-Phase%207%20of%208-yellow">
</p>

---

## What it does

Moving a catalogue from Magento, WooCommerce or a spreadsheet into Shopify usually fails on the details: packed attribute columns, variants spread over many rows, values that should be tags, metafields or metaobjects. This app walks you through those decisions one step at a time and records every one, so the final import package is predictable.

- **Local-first.** Files never leave your computer. No Shopify login is needed to prepare data.
- **Nothing is decided for you.** The app suggests; you approve, change or exclude.
- **Originals are never modified.** Uploaded files are stored once and all derived data is kept separately.
- **Resumable.** Close the app and come back later; every decision is saved per project.

## Workflow

```mermaid
flowchart LR
  A[Upload] --> B[Analyse]
  B --> C[Map fields]
  C --> D[Attributes and metafields]
  D --> E[Metaobjects]
  E --> F[Validate]
  F --> G[Preview]
  G --> H[Import package]

  classDef done fill:#cdfee1,stroke:#0c5132,color:#0c5132;
  classDef todo fill:#f1f1f1,stroke:#8a8a8a,color:#616161;
  class A,B,C,D,E,F,G done;
  class H todo;
```

| Step | What you get | Status |
|---|---|---|
| **Upload** | CSV, TSV, Excel (`.xlsx`) and JSON files up to 200 MB, with a paged preview | Available |
| **Analyse** | Column types, fill rates, distinct values, duplicate columns, source platform detection | Available |
| **Map fields** | Suggested Shopify field for each column, with the reason and a confidence level | Available |
| **Attributes and metafields** | Each attribute sent to a tag, a standard field, a variant option or a metafield | Available |
| **Metaobjects** | Reusable records (size guides, designers, swatches) detected and linked to products | Available |
| **Validate** | Checks the products that will be built: missing titles, duplicate handles and variants, bad prices, relative image paths, metafield values that do not fit their type, near-duplicate metaobject entries. What Shopify would reject is left out automatically instead of blocking | Available |
| **Preview and package** | Searchable product preview, then a downloadable package (see below). **Generate package** validates on the spot and builds the files | Available |
| **Shopify import** | Connect a store and run the import | Planned |

### The import package

| File | Use it for |
|---|---|
| `products-matrixify.csv` | **Recommended.** Import with the [Matrixify](https://matrixify.app) app. Carries variants (up to 2,048 per product), collections, country of origin, HS code and typed metafields, with no definitions to create first |
| `products.csv` | Shopify's own **Products > Import**. Standard columns only, so it always imports; up to 100 variants per product, split into parts under 15 MB |
| `products-with-metafields.csv` | Same CSV plus metafield columns. Create the metafield definitions in Shopify first |
| `products.jsonl`, definitions, entries, `collections.json`, `manifest.json`, `README.txt` | Complete data for the future import engine, and a record of what was built |

**Images.** Magento exports only short paths such as `/1/3/photo.jpg`. Enter your Magento store address (for example `https://www.yourstore.com`) under **Product images** on the Validation page: every path is completed with `/media/catalog/product` and the Matrixify file carries the full links in `Image Src`, so Matrixify downloads the pictures into Shopify during the import. Without an address, products are packaged without images.

What the builder does with Magento exports: skips store-view override rows, repairs garbled text, treats `#N/A` as empty, turns `product_online = 2` into Draft, converts country names to codes, builds options from the variation attributes, and turns category paths into collection titles (`Men - Shop by Sport`).

**Nothing blocks the package, and nothing is made up.** A variant with no valid price or a repeated option combination is dropped from its product; a product with no valid variant (or another blocking problem) is left out; a bad metafield value is removed. Everything left out is listed as a warning on the Validation page.

## Quick start

### 1. Requirements

| Tool | Version | Check with |
|---|---|---|
| [Node.js](https://nodejs.org) | 22 or newer (developed on 26) | `node -v` |
| npm | 10 or newer | `npm -v` |
| Git | any recent | `git --version` |

No database server is needed. SQLite is a single file created for you.

### 2. Install

```bash
git clone https://github.com/AbhishekG-DevGrowisto/Migration-Manager.git
cd Migration-Manager

# installs the root, server and client packages
npm run install:all
```

### 3. Create the database

```bash
cd server
npx prisma generate          # builds the database client
npx prisma migrate deploy    # creates storage/database/app.db
cd ..
```

### 4. Run

```bash
npm run dev
```

| Service | Address |
|---|---|
| App (open this) | http://localhost:5173 |
| API | http://127.0.0.1:4000 |

Create a project, upload a file and follow the buttons on the file row: **Map fields**, **Attributes**, **Metaobjects**, **Validate**, **Package**. Nothing has to be fixed before a package can be generated: what Shopify would reject is left out and listed. Enter your Magento store address on the Validation page to include the product images. The package never leaves your machine.

If you pulled this update onto an existing install, run `npx prisma migrate deploy` and `npx prisma generate` inside `server/` once.

## Commands

Run these from the repository root.

| Command | What it does |
|---|---|
| `npm run install:all` | Installs dependencies for the root, server and client |
| `npm run dev` | Starts the API and the UI together, with reload on change |
| `npm test` | Runs the server test suite (Vitest and Supertest) |
| `npm run typecheck` | Type-checks the server and builds the client |

After changing `server/prisma/schema.prisma`, run these from `server/`:

```bash
npx prisma migrate dev --name describe_the_change
npx prisma generate
```

## Configuration

The app runs without any configuration. These environment variables are optional:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | Port of the API |
| `STORAGE_ROOT` | `./storage` | Where the database and project files are kept |
| `MAX_UPLOAD_MB` | `200` | Upload size limit |
| `DATABASE_URL` | `file:../storage/database/app.db` | Used by the Prisma CLI only |

Upload limits by format: CSV and TSV 200 MB, JSON 100 MB, Excel 50 MB.

## Project structure

```
client/                 React 19 + TypeScript + Vite (UI)
  src/pages             Dashboard, projects, mapping, attributes, metaobjects, validation, package
  src/components        Dialogs, file list, workflow stepper
  src/api               Typed API clients

server/                 Express 5 + TypeScript (API)
  src/routes            URL to controller
  src/controllers       Request parsing and responses
  src/services          Business logic
  src/schemas           Zod validation
  src/parsers           CSV, Excel and JSON readers
  src/mapping           Column analysis and field suggestions
  src/metafields        Attribute and metafield recommendations
  src/metaobjects       Metaobject detection and entry extraction
  src/package-generator Rows + decisions to products (transform), leaving out invalid data, CSV/JSONL/Matrixify writers
  src/validation        Validation rules
  prisma/               Database schema and migrations
  tests/                Unit and API tests

storage/                Local data, ignored by Git
  database/app.db       SQLite database
  projects/<id>/        original/  processed/  exports/
```

## Tech stack

| Layer | Tools |
|---|---|
| UI | React 19, TypeScript, Vite, React Router, TanStack Query |
| API | Node.js, Express 5, TypeScript, Zod, Multer |
| Data | SQLite, Prisma 7 |
| Parsing and output | PapaParse, read-excel-file, fflate (zip) |
| Tests | Vitest, Supertest |

## Data and privacy

- The API listens on `127.0.0.1` only, so it is not reachable from other machines.
- Uploaded files are saved to `storage/projects/<id>/original/` and are never changed.
- Everything derived from them goes to `processed/`, and each project has its own folder.
- `storage/` and `.env` files are ignored by Git. Do not commit customer data.
- No Shopify credentials are stored or requested by the current version.

## Troubleshooting

<details>
<summary><b>Install fails with a message about blocked install scripts</b></summary>

Newer npm versions block package install scripts by default. The packages this project needs (`better-sqlite3`, `esbuild`, `prisma`, `@prisma/engines`) are already approved in `server/package.json`. If your npm still blocks them, run this inside `server/`:

```bash
npm install-scripts approve better-sqlite3 esbuild @prisma/engines prisma
```
</details>

<details>
<summary><b>"Cannot find module ../generated/prisma/client"</b></summary>

The database client is generated, not committed. Run `npx prisma generate` inside `server/`.
</details>

<details>
<summary><b>The app opens but every request fails</b></summary>

The database has not been created yet. Run `npx prisma migrate deploy` inside `server/`, then restart `npm run dev`.
</details>

<details>
<summary><b>Port 4000 or 5173 is already in use</b></summary>

Stop the other program, or set the `PORT` environment variable before starting (PowerShell: `$env:PORT = 4100`, macOS/Linux: `export PORT=4100`). If you change the API port, update the proxy target in `client/vite.config.ts` to match.
</details>

<details>
<summary><b>An old Excel file (.xls) is rejected</b></summary>

Only `.xlsx` is supported. Open the file in Excel and save it as `.xlsx` or CSV.
</details>

## Contributing

1. Create a branch from `main`.
2. Make your change and add tests under `server/tests/`.
3. Run `npm test` and `npm run typecheck`; both must pass.
4. Open a pull request that says what changed and why.

Design notes and decisions for each phase are kept in [`CLAUDE.md`](CLAUDE.md).
