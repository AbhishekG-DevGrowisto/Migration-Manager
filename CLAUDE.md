# Shopify Migration Manager

Local-first web app that prepares complex product data for a Shopify import: upload → parse → analyse → map → define metafields/metaobjects → validate → generate an import package. All processing is local. **No Shopify auth or API code until Phase 8.**

## Run

```
npm run install:all    # one time
npm run dev            # API http://127.0.0.1:4000 + UI http://localhost:5173
npm test               # server tests (Vitest + Supertest)
npm run typecheck      # server tsc + client tsc/vite build
```

First-time database setup (from `server/`): `npx prisma generate` (client is generated, git-ignored; "Cannot find module ../generated/prisma/client" means this was skipped) then `npx prisma migrate deploy`. After editing `schema.prisma`: `npx prisma migrate dev --name <change>` then `npx prisma generate`.

Single test (from `server/`): `npx vitest run tests/mapping.unit.test.ts` or `npx vitest run -t "name fragment"`. Server-only typecheck: `npm run typecheck --prefix server`. There is no linter configured. Test files per area: `*.unit.test.ts` (pure logic) and `*.api.test.ts` (Supertest against an isolated storage root + migrated DB from `tests/helpers.ts`).

Optional env vars: `PORT` (4000; if changed, update the proxy in `client/vite.config.ts`), `STORAGE_ROOT` (`./storage`), `MAX_UPLOAD_MB` (200), `DATABASE_URL` (Prisma CLI only).

Windows note: npm 12 blocks install scripts by default; `better-sqlite3`, `esbuild`, `prisma`, `@prisma/engines` are approved via `allowScripts` in `server/package.json`.

## Architecture

```
client/    React 19 + TS + Vite. Proxies /api -> 127.0.0.1:4000. Plain-CSS Polaris-style UI.
server/    Express 5 + TS (ESM, run with tsx). Layers: routes -> controllers -> services -> Prisma.
  src/routes, controllers, services, schemas (Zod), middleware, config
  src/parsers, mapping, metafields, metaobjects          (parse, analyse, recommend; pure logic)
  src/package-generator (transform = rows+decisions -> product drafts, convert, outputs = CSV/JSONL), src/validation (rules)
  prisma/    schema.prisma + migrations;  generated client -> src/generated/prisma (git-ignored)
storage/   git-ignored local data
  database/app.db
  projects/<projectId>/{original,processed,exports}
```

Rules: original uploads are written once to `original/` and never modified; derived data goes to `processed/`; each project is isolated by its own folder; server binds to 127.0.0.1 only; no Shopify credentials needed locally.

API responses: `{ data }` on success, `{ error: { message, details? } }` on failure.

## Decisions

- **Prisma 7.10.1 (pinned)**, not 8: npm `latest` is 8.0.0-rc.43 (release candidate). SQLite via `@prisma/adapter-better-sqlite3`. `prisma.config.ts` holds the datasource URL; default `file:../storage/database/app.db`. No `.env` is required.
- **No Polaris**: `@shopify/polaris` 13.x peers on React 18 only; project uses React 19. UI is a small custom Polaris-style CSS system (`client/src/index.css`).
- **Status / step stored as strings** (SQLite has no enums); allowed values live in `server/src/config/constants.ts` and are enforced by Zod.
- **Project names unique among active projects**, case-insensitive; archived projects free their name.
- **Root `package.json`** only holds scripts (concurrently); client and server remain separate packages.
- Large raw datasets (Phase 2+) go to files in `processed/`, with metadata/summaries in SQLite.
- Windows gotcha: PowerShell 5.1 `Set-Content -Encoding utf8` writes a BOM that breaks `schema.prisma`; write files without BOM.

## Phase 2: uploads and parsing

- Endpoints (all under `/api/projects/:id/files`): `GET` list, `POST` upload (multipart field `file`), `GET /:fileId`, `GET /:fileId/preview?offset&limit` (limit max 200), `POST /:fileId/reparse {sheet}` (Excel), `DELETE /:fileId`.
- Size limits: hard cap 200 MB (`MAX_UPLOAD_MB` env overrides; tests use 2). Per format: CSV/TSV 200 MB, JSON 100 MB, xlsx 50 MB. Only CSV is parsed row by row (Papa `step`) with rows written to disk in 5000-row batches; JSON and xlsx must be fully loaded to parse, hence the lower caps. Rows go to `rows.ndjson.tmp` and replace `rows.ndjson` only on success, so a failed re-parse keeps the old data. Measured: 194 MB / 900k-row CSV parsed in ~4 s, server peak ~600 MB RSS; `rows.ndjson` is about 2x the CSV size on disk.
- Flow: multer saves to `original/<fileId>.<ext>` (generated 24-hex id; the user-supplied name is only stored in the DB, basename-sanitised) -> SHA-256 -> parse -> rows written to `processed/<fileId>/rows.ndjson` -> `SourceFile` row. Preview streams the first N lines, so it never loads the whole file.
- Formats: CSV/TSV (PapaParse, delimiter auto-detected, BOM stripped, all values kept as strings so "00123" survives), `.xlsx` (read-excel-file; first non-empty sheet by default, `reparse` switches sheet from the untouched original), JSON (array of objects, or an object containing one; nested values kept). Legacy `.xls` is rejected with a hint.
- Duplicate content in the same project -> 409 (unique `projectId + sha256`). Unparseable files are stored with `status=FAILED` + `parseError` (HTTP 201) so the user sees what failed and can delete them. Limit 50 MB (413). Archived projects cannot receive uploads (409).
- Project status moves DRAFT -> IN_PROGRESS on the first successful parse; `currentStep` stays `UPLOAD` (analysis is Phase 3).
- Excel library choice: the registry `xlsx` is the old vulnerable SheetJS; the fixed build is only on SheetJS's CDN and npm 12 blocks remote tarballs (EALLOWREMOTE); `exceljs` pulls vulnerable `unzipper`/`glob`/`uuid`. `read-excel-file` has a clean audit.
- Tests: `tests/helpers.ts` builds an isolated storage root + migrated DB; `parsers.test.ts` (unit) and `files.test.ts` (API) cover parsing edge cases, upload rules, hash-identical originals, traversal-safe names, cleanup on delete.

## Phase 3: analysis and field mapping

- `server/src/mapping/`: `shopifyFields.ts` (catalog: product, seo, variant, inventory, option, media + `structure.*` pseudo-fields for the source's own organisation: product type, visibility, store view, parent SKU, packed variations/attributes, sale price), `analyze.ts` (one streaming pass: type, fill rate, distinct count, samples, top values, exact duplicate columns), `suggest.ts` (platform detection + alias tables + content checks + conflict resolution), `profile.ts` (dataset profile + mapping health checks).
- Analysis is cached in `processed/<fileId>/analysis.json` (versioned: `ANALYSIS_VERSION`; recomputed when the version, row count or columns differ; deleted on re-parse). Distinct counts are HyperLogLog (~2%) except for key-like columns (sku, handle, url key, barcode...) and columns with <=100 values, which are exact (`distinctExact`).
- Platform detection: Magento 2, Shopify CSV, WooCommerce, else unknown. Per-platform alias overrides (e.g. Magento `product_type` = source type, Shopify `Type` = product type; `special_price`/Woo `Sale price` are `structure.specialPrice`, not price).
- Rules baked in: unknown columns are **never** auto-assigned to metafields (they stay `unassigned` with a hint); suggestions stay `SUGGESTED` until the user approves or edits (`APPROVED`); unassigned columns can never be bulk-approved; empty columns, Magento system/config flags, alternate image roles and exact duplicate columns are suggested as `ignore` (medium/high confidence, reason shown), never silently dropped.
- `FieldMapping` table (per file + source column): targetType shopify|metafield|ignore|unassigned, targetField (catalog id), config JSON (e.g. option name), confidence, reason, status. Mappings re-sync with the file's columns on every read: same-name columns keep the user's decision, vanished columns are dropped, new columns get suggestions.
- API: `GET /api/shopify-fields`; under `/projects/:id/files/:fileId`: `GET /mapping`, `PUT /mapping/column`, `POST /mapping/approve {minConfidence}`, `POST /mapping/reset`, `POST /analysis/refresh`. First mapping read moves the project step UPLOAD -> MAPPING.
- UI: `/projects/:id/files/:fileId/mapping` (profile, health, per-column destination dropdown grouped by level, bulk approve, reset). Metafield namespace/key/type are Phase 4; `structure.*` columns are consumed by later transformation steps.
- Measured on a real 147 MB Magento export (55,600 rows x 89 columns): first analysis ~4 s, cached read ~13 ms.

## Phase 4: metafield definitions

- Sources of candidates (per file): (1) columns the user set to "Keep as a metafield" in mapping; (2) every key inside a column mapped to `structure.attributesKeyValue` (e.g. Magento `additional_attributes`). Nothing else becomes a candidate, and nothing is approved automatically.
- `server/src/metafields/`: `packed.ts` (parser for `key=value,key=value`; values are usually unquoted and contain commas, so a comma only ends a value when directly followed by the next `key=`; also extracts variant axes from the packed variations column), `types.ts` (Shopify metafield type catalog incl. `list.*` variants, namespace/key rules, reserved namespace prefixes), `recommend.ts` (key slug, display name, type recommendation from the values, `typeWarning` when data does not fit a chosen type).
- Type rules: yes/no -> boolean; numbers -> number_integer/number_decimal; ISO-like dates -> date/date_time; absolute URLs -> url (paths stay text); JSON -> json; HTML -> multi_line_text_field (rich text needs conversion); `a|b|c` values -> list.single_line_text_field; names ending in gtin/ean/sku/code/id... -> text (identifiers); everything else single- or multi-line text by length/line breaks.
- Attribute statistics come from one streaming pass (`KeyedAnalyzer`, max 1000 keys), cached in `processed/<fileId>/attributes.json` (`ATTRIBUTES_VERSION`; removed on re-parse). `ANALYSIS_VERSION` is 3 (adds `pipeShare`, `multiline`).
- `MetafieldDefinition` rows: status SUGGESTED | APPROVED | EXCLUDED. Only APPROVED goes into the import package. Defaults: owner PRODUCT, namespace `custom`. Keys used as variant axes and keys on <1% of rows are low confidence with the reason shown. Attribute recommendations are capped at medium confidence (the user has not asked for them).
- Identity = (ownerType, namespace, key). Duplicates inside a file are refused (409). The same identity approved in another file of the project is a shared definition and must have the same type (409 otherwise); new files reuse approved definitions for same-named sources.
- Sync on every read: new sources get recommendations, definitions whose source disappeared (mapping changed, key gone) are deleted, existing rows are kept.
- API: `GET /api/metafield-types`; under `/projects/:id/files/:fileId/metafields`: `GET`, `PUT /:defId`, `POST /bulk {action: approve|exclude|restore, ids}`, `POST /reset`. First read with candidates moves the project step to METAFIELDS.
- UI: `/projects/:id/files/:fileId/metafields` (edit dialog for owner/namespace/key/name/type, per-row approve/exclude/restore, "Approve shown"/"Exclude shown" on the filtered list).
- **Destinations (revised after user feedback: attributes are not all metafields).** Each row has `destination`: `tag` (config `{tagMode: flag, tag}` = add a fixed tag when the value is Yes, or `{tagMode: value, prefix?}` = one tag per value), `field` (`targetField` = a catalog id from `ATTRIBUTE_FIELDS`: product/seo/variant/inventory levels, not tags/media/structure), `option` (config `{optionName}`), or `metafield` (namespace/key/type as above). `recommendDestination` follows the Shopify product admin: Yes/No flags -> tags (badge words high, store-setting words such as rma/sitemap/exclude stay low-confidence metafields), gtin/ean/upc -> Barcode, cost -> Cost per item, brand -> Vendor, product_type* -> Product type, category -> Category (needs taxonomy matching), country_of_origin/manufacture -> Country of origin, hs_code -> HS code, variant axes -> options, test_* -> low. Anything else has no standard home and is a metafield candidate. A single-value field accepts one source (another attribute or a mapped column): 409 otherwise. More than 3 options is an error issue. `destinationWarning` checks fit (flag tag on non-Yes/No values, flag never Yes, >250 tags, non-numeric cost, >100 option values).
- Catalog additions: `variant.countryOfOrigin`, `variant.hsCode`; the column alias `country_of_manufacture` now maps there.
- Not done here: owner (product vs variant) is not inferred from the data; value conversion (dates to ISO, HTML to rich text, measurement units) happens when the package is built; metaobject references are Phase 5.
- Measured on the real Magento export: 43 attribute keys from 54,560 rows, first read ~10 s (includes re-analysis), cached ~20 ms.

## Phase 5: metaobjects

- Candidates come **only** from sources the user keeps as metafields (destination `metafield`, not excluded). Tags, Shopify fields and options never seed a metaobject (e.g. `brand_name` goes to Vendor, so it cannot). Nothing is approved automatically.
- `server/src/metaobjects/detect.ts` (pure, names + statistics), three kinds: `group` (attributes sharing a non-generic prefix such as `designer_name/_logo/_country`; key member = exact prefix, else `_name/_title/_code/_id`, else lowest distinct; high confidence), `json` (values are JSON objects or arrays of objects; fields come from the data), `values` (text, 2-300 distinct, each used on >= 10 rows on average, <= 120 chars; medium when the name denotes a thing (guide, chart, material, collection...), otherwise low with "only worth it if each value needs details"). Skipped: `test_*`, image/file/url names, values that are paths or `no_selection`.
- `extract.ts`: one streaming pass builds the entries of every candidate (max 5000 distinct collected, 2000 most used stored), with per-entry row counts, unique handles, JSON field types (boolean/number/url/color/json/text) and, for groups, `consistency` = share of rows whose members agree with the entry. Groups below 0.95 are dropped and their key falls back to a plain `values` candidate; a confirmed group hides the `values` candidate of its key. Pipe-separated values are split and referenced as a list.
- Cache: `processed/<fileId>/metaobjects.json` (`EXTRACTION_VERSION`, signature of the candidate set, row count); removed on re-parse. Entries are **not** stored in SQLite; they are derived.
- `MetaobjectDefinition` rows hold the definition and the decision (SUGGESTED | APPROVED | EXCLUDED). Sync on every read: new candidates are added, definitions whose candidate vanished (attribute no longer a metafield) are deleted, the rest keep the user's edits.
- Relationship: the metafield of the key source becomes `metaobject_reference` (or `list.metaobject_reference`) when the definition is approved; other group members are absorbed as fields (`absorbedSources`). Excluded or undecided = the value stays a plain metafield. The actual switch happens when the package is built (Phase 7).
- Definition builder rules: type `^[a-z0-9_-]{3,255}$`, unique per file among non-excluded (409); field keys `^[a-z0-9_-]{2,64}$`, unique; a field's `from` must be one of the detected sources (or `null` = empty field added by the user, e.g. an image to fill in Shopify); the identifying field cannot be removed; the display field must be filled from data. Saving an edit approves.
- API under `/projects/:id/files/:fileId/metaobjects`: `GET`, `PUT /:moId`, `GET /:moId/entries?offset&limit` (max 200), `POST /reset`. First read that creates suggestions moves the project step to METAOBJECTS.
- UI: `/projects/:id/files/:fileId/metaobjects` (linked from the file row and the attributes page): definition table, `MetaobjectFormModal` (builder), `MetaobjectEntriesModal` (paged entries).
- Not done here: one metaobject shared across files of a project; metaobject fields that reference other metaobjects; values of empty fields; cleaning near-duplicate entries (e.g. "Polyster Blend" vs "Polyester Blend" is Phase 6 validation).
- Measured on the real Magento export: 12 suggestions (3 medium: `size_chart_guide` 21 entries, `material` 10, `product_collection_filter` 4; 9 low filter lists), no groups or JSON; first read ~2.2 s, cached ~23 ms.

## Phase 6: validation

- Everything validates the **built products**, not raw rows. `server/src/package-generator/transform.ts` (`buildDrafts`, pure, two streaming passes over `rows.ndjson`) turns rows + all decisions into `ProductDraft`s; `convert.ts` holds the value converters (a converter returns `undefined` = empty, `null` = present but unusable; the raw text is kept in `bad` so validation can report it instead of dropping it silently).
- Builder rules: only APPROVED metafield/attribute definitions and APPROVED metaobjects are used; mappings are used even while SUGGESTED (validation then raises `MAPPING_UNAPPROVED`, an error). Rows with a store-view code other than empty/admin/all/global (so including `default`) are skipped as partial overrides. `grouped|bundle|external|...` source types are skipped with a warning. Parents = rows with a packed variations value or a `configurable|variable|parent` type; pass 1 collects parents and the child SKUs listed in their variations (with axis values), pass 2 attaches children (also via a mapped `structure.parentSku`). A child whose parent is not in the file becomes its own product (`orphan`). Otherwise rows sharing a handle merge (Shopify CSV layout: later rows add variants/images). Option slots = mapped `option.N.value` columns first, then attributes whose destination is `option`; a slot is kept for a product only when some variant has a value. Sale price (`structure.specialPrice`) becomes the price with the old price as compare-at, only inside its date window and when lower. Image paths get `SourceFile.imageBaseUrl` prepended (`PUT .../settings`); protocol-relative URLs get `https:`. Handles are generated from titles (unique, `-2` suffix) when the source has none.
- Metaobject references: a metafield whose source is the `keySource` of an APPROVED metaobject becomes `metaobject_reference`/`list.metaobject_reference` carrying `ref {type, handles}`; group members absorbed into the metaobject produce no metafield. Entry lookup is by display value (JSON kind: `stable()` of the record).
- `server/src/validation/rules.ts`: the `RULES` table (code -> level + title) is the single source for the summary and UI; `validateProducts` runs product/variant/media/metafield rules and the cross-product ones (duplicate handle = error, duplicate SKU = warning). Setup rules (unapproved mappings, unassigned columns with data, metafield key/namespace/reserved/duplicate, metaobject approved without its linking metafield, near-duplicate metaobject entries, skipped rows, sale prices) live in `validation.service.ts`. Near-duplicates = values equal after ignoring case/punctuation or 1 edit apart (2 edits would flag "men"/"women" style pairs).
- Errors block the package; warnings and notes do not. Counts are exact; only the first 200 examples per rule are stored (`processed/<fileId>/validation.ndjson`). The `ValidationRun` row keeps only the latest run per file, with a `signature` (hash of file hash, row count, image base URL, mappings, definitions, metaobject definitions). `stale` = signature differs from the current one.
- Drafts are cached in `processed/<fileId>/drafts.ndjson` + `drafts.meta.json` (`BUILD_VERSION`, signature, stats); removed on re-parse. Measured: 60,000 rows -> 12,000 products / 48,000 variants builds in ~0.6 s and validates in ~0.1 s (208 MB RSS); all drafts are loaded into memory for validation.
- API under `/projects/:id/files/:fileId`: `GET /validation`, `POST /validation/run`, `GET /validation/issues?code&level&offset&limit` (max 200), `PUT /settings {imageBaseUrl|null}`, `GET /products?q&offset&limit` (max 50; preview of the built drafts).
- UI: `/projects/:id/files/:fileId/validation` (image base URL, rule table with examples and a link to where each rule is fixed).
- Magento specifics found on the real 147 MB export (all in `transform.ts` / `convert.ts`): every non-empty `store_view_code` (including `default`) is a partial override row and is skipped; `product_online` 2 = disabled (DRAFT); `tax_class_name` "Taxable Goods" = taxable, "None" = not; country names ("Vietnam") become codes; mojibake (`Ã¢â‚¬â€` for `—`, double-encoded) is repaired in `clean()`; the variation axes of configurable products (`size`, `color`) become product options when the user has not approved an option for that axis (reported as `OPTIONS_FROM_VARIATIONS`), and a readable `filter_<axis>` value replaces a hex list only when it keeps the variants distinct; products with more than 250 images keep their variant images first and the rest are cut (`TOO_MANY_IMAGES`, a warning). `BUILD_VERSION` is 2.
- Sidebar (`AppLayout.tsx`): the migration steps link to the project/file on screen, else the last one used (localStorage `smm:last-work`), else the newest project's first parsed file. The Validation page has "Approve all suggestions" (approves mapping and attribute suggestions, never metaobjects, then validates).
- **Always leave out what Shopify would reject** (there is no skip button any more; `SourceFile.testMode` was removed). `package-generator/skip.ts` (`skipInvalidProducts`, run in `ensureDrafts` after every build) first drops single bad variants (no valid price, negative price, missing or repeated option values; the first of a repeated combination stays; warning `VARIANTS_SKIPPED`), then leaves out every product with no valid variant or any other blocking problem (it reuses `validateProducts` per product, plus duplicate handles), and drops single bad images/metafield values from the products that stay. Rules with level `error` in `RULES` are reported as warnings (`levelOf` in `validation.service.ts`), so nothing blocks the package; `POST .../package` validates on the spot when the last run is missing or stale and only refuses (409) when no product survives. **Nothing is invented** (an earlier dummy-data version was removed on user request). Left-out products/variants/images are warnings (`PRODUCT_SKIPPED`, `VARIANTS_SKIPPED`, `IMAGE_URL_SKIPPED`) counted in `stats.skipped`. `BUILD_VERSION` is 10.
- **Images.** Magento exports only short paths (`/1/3/photo.jpg`). The user enters the Magento store address as `SourceFile.imageBaseUrl` (Validation page, "Product images"); `magentoMediaBase` adds `/media/catalog/product` to a bare address (what Matrixify's "Old server URL" does) and `absolutize` completes every path. Only absolute http(s) links are packaged; without an address no image is written. The Matrixify file puts all links of a product in `Image Src` separated by `;` and the variant image in `Variant Image`; Matrixify downloads them into Shopify. Do not guess the store address.
- **Shopify CSV rules** (`outputs.ts`): `products.csv` has the standard columns only, so it always imports; metafield columns go to `products-with-metafields.csv` (Shopify rejects columns whose definition does not exist, so create definitions first). Product Category is left empty (only taxonomy names are accepted). Only absolute http(s) image URLs are written (`importableMedia`), SEO title is cut to 70, SEO description to 320, tags to 255. More than 100 variants on a product is an error (CSV import limit). A CSV over 14 MB is split between products into `products-part-N.csv` (Shopify's limit is 15 MB; `writeCsvParts`). Spreadsheet error literals (`#N/A`) count as empty. Check a real package with a Papa-based script over `products.csv` (column counts, option/variant uniqueness, numeric fields) before telling the user it will import. `BUILD_VERSION` is 10.
- **Matrixify file** (`products-matrixify.csv`, recommended; written by `productMatrixifyRows` in `outputs.ts`, column names from https://matrixify.app/documentation/products/): one row per variant, product fields on the first row only, `Command`/`Variant Command` MERGE, `Status` Active/Draft/Archived, `Variant Inventory Tracker` = `shopify`, empty option name/value when there are no options, `Custom Collections` (comma-separated titles), `Variant Country of Origin`, `Variant HS Code`, typed metafield columns `Metafield: ns.key [type]` / `Variant Metafield: ...` (Matrixify creates them without definitions; metaobject references are not written). Limit 2,048 variants (Shopify's own CSV: 100, so `products.csv` skips those products and the manifest counts them in `productsOnlyInMatrixifyFile`; info rule `VARIANTS_OVER_100`). Magento category paths become collection titles (`collectionTitle`: root "Default Category" dropped, `/` -> ` - `). Matrixify reads Shopify's native CSV too, so both files work with it.
- Known limits: WooCommerce parents referenced as `id:123` are not resolved (children become products, flagged `ORPHAN_VARIANT`); country of origin must already be a 2-letter code; owner type (product vs variant) of a metafield is whatever was approved; weights without a unit are assumed kilograms (warning).

## Phase 7: preview and import package

- Preview = the same drafts (`/products`), shown on `/projects/:id/files/:fileId/package` together with the package card.
- `POST .../package` refuses (409) unless the latest validation exists, is not stale and has 0 errors. It writes `storage/projects/<id>/exports/<fileId>/<packageId>/` and keeps only the latest package per file (older dirs and `ImportPackage` rows are deleted). Files (whitelist `PACKAGE_FILES` in `package.service.ts`; the download route never takes a path from the client): `products.csv` (Shopify product CSV with plain-text metafield columns `Name (product.metafields.ns.key)`; variant metafields use `variant.metafields`), `products.jsonl` (complete: options, variants with `optionValues`, media, metafields, `metaobjectRefs {type, handles}`, collections, country/HS code; for the Phase 8 import engine), `metafield-definitions.json` (references carry `validations.metaobjectType`), `metaobject-definitions.json`, `metaobject-entries.jsonl`, `collections.json`, `validation-report.json`, `manifest.json`, `README.txt`.
- CSV limits (also in the manifest): cannot hold metaobject references, collections, country of origin or HS code. Single-variant products get option `Title` / `Default Title`. Status = source status, else DRAFT when the source marks it unpublished, else ACTIVE. Money is written with at least 2 decimals; missing price becomes `0.00` (validation warns).
- `GET .../package` (info + `stale`), `GET .../package/download` (streamed zip via fflate, now a runtime dependency), `GET .../package/files/:name`. Generating moves the project to step PACKAGE and status EXPORTED; a successful validation moves it to VALIDATION / READY.
- Metaobject entry values that do not fit their field type are dropped and counted in the manifest (`metaobjectEntryValuesDropped`).
- UI: `PackagePage` (package card, download links, searchable paged preview with expandable variants/metafields).
- Nothing here talks to Shopify. Phase 8 (store connection, creating definitions/entries/products from the package, resolving metaobject references to ids) is not started.

## Database (current)

`Project`: id (cuid), name, description?, sourcePlatform?, status, currentStep, archivedAt?, createdAt, updatedAt.
`SourceFile`: id (24-hex), projectId (FK, cascade), originalName, format (csv|xlsx|json), size, sha256, status (PARSED|FAILED), parseError?, rowCount, columns (JSON), sheets? (JSON), selectedSheet?, warnings (JSON), createdAt; unique (projectId, sha256).
`FieldMapping`: id, sourceFileId (FK, cascade), sourceColumn, targetType, targetField?, config? (JSON), confidence, reason, status (SUGGESTED|APPROVED); unique (sourceFileId, sourceColumn).
`MetafieldDefinition`: id, projectId, sourceFileId (FK, cascade), sourceKind (column|attribute), sourceColumn, sourceKey, destination (metafield|tag|field|option), targetField?, config? (JSON), ownerType, namespace, key, name, description?, type, status, confidence, reason; unique (sourceFileId, sourceKind, sourceColumn, sourceKey).
`MetaobjectDefinition`: id, projectId, sourceFileId (FK, cascade), detectionKey (`kind:sources`), kind (values|json|group), type, name, displayField, fields (JSON `[{key,name,type,from}]`), sources (JSON), keySource, list, status, confidence, reason; unique (sourceFileId, detectionKey). No separate relation table: the relation is keySource -> its metafield definition.
`ValidationRun`: id, projectId, sourceFileId (FK, cascade), signature, errors, warnings, infos, productCount, variantCount, summary (JSON `[{code, level, title, count}]`), createdAt. Latest run per file only; issues are in `processed/<fileId>/validation.ndjson`.
`ImportPackage`: id, projectId, sourceFileId (FK, cascade), signature, counts (JSON), files (JSON), warnings, createdAt. Latest package per file only.
`SourceFile.imageBaseUrl`: optional prefix for relative image paths.

## Phases

- [x] **Phase 1** – setup, DB, dashboard, project create/list/search/edit/archive/restore/delete
- [x] **Phase 2** – CSV/TSV/Excel(.xlsx)/JSON upload, parsing, paged preview, raw + processed data storage (multer, papaparse, read-excel-file)
- [x] **Phase 3** – column analysis, platform detection, standard Shopify field mapping, variant-structure detection, mapping UI
- [x] **Phase 4** – metafield recommendations (namespace, key, type), packed-attribute expansion, definitions UI
- [x] **Phase 5** – metaobject detection (value lists, JSON records, attribute groups), definition builder, product -> entry reference mapping
- [x] **Phase 6** – validation engine (product builder, rules, validation UI)
- [x] **Phase 7** – preview + import package generation/download (CSV, JSONL, definitions, zip)
- [ ] Phase 8+ – Shopify auth and import engine
