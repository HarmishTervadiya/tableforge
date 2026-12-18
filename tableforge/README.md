# TableForge: Web Table and List Extractor to CSV and Excel

**Extract any HTML `<table>` or repeating DOM list to CSV, TSV, Markdown, JSON, and Excel (`.xlsx`) locally in your browser with one-time Pro pricing.**

> **No 250-row cap. Unlimited CSV and Markdown copy FREE forever.**  
> Pay **$14.99 once** for native multi-sheet Excel (`.xlsx`), Multi-Page Auto-Capture, Data Cleaner, SQL `INSERT` export, and Saved Site Recipes.

[![Try Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0d745a?style=for-the-badge)](https://harmishtervadiya.github.io/tableforge/#demo)
[![Firefox Add-ons](https://img.shields.io/badge/Firefox%20Add--ons-Install%20Free-ff7139?style=for-the-badge)](https://harmishtervadiya.github.io/tableforge/#install-firefox)
[![Microsoft Edge Add-ons](https://img.shields.io/badge/Microsoft%20Edge-Install%20Free-0078d7?style=for-the-badge)](https://harmishtervadiya.github.io/tableforge/#install-edge)
[![License Price](https://img.shields.io/badge/Pro%20Lifetime-%2414.99%20One--Time-059669?style=for-the-badge)](https://harmishtervadiya.github.io/tableforge/#pricing)

---

## Why TableForge?

Many browser table scrapers impose **250-row export caps** or lock basic workflows behind recurring monthly subscriptions. TableForge takes a **local-first, value-first** approach:

- **Unlimited rows in the Free edition:** Export 50 rows or 50,000 rows to CSV, TSV, Markdown, or JSON with no artificial row caps.
- **Handles real-world messy HTML:** Expands `colspan` and `rowspan` cells cleanly and detects repeating product, directory, and lead lists even when pages do not use `<table>`.
- **100% Client-Side Processing:** Every DOM scan, transform, and file export happens inside your browser tab. Webpage data stays on your device.
- **Zero Dependencies:** Built with standard ES modules and native browser APIs, keeping the extension auditable, fast, and lightweight.

---

## Free vs. Pro Lifetime Comparison

**No 250-row cap and no recurring subscription.**

| Capability | TableForge Free ($0 Forever) | TableForge Pro ($14.99 One-Time) |
| :--- | :---: | :---: |
| Unlimited-row HTML `<table>` and repeating list detection | ✅ | ✅ |
| Accurate `colspan` / `rowspan` matrix expansion | ✅ | ✅ |
| Unlimited `.csv` file download (RFC 4180 + formula safety) | ✅ | ✅ |
| Unlimited clipboard copy as **TSV**, **Markdown**, and **JSON** | ✅ | ✅ |
| Account required / Telemetry collected | None | None |
| Native multi-sheet **Excel (`.xlsx`)** builder (offline) | Pro only | ✅ |
| **Multi-Page Pagination and Infinite-Scroll** auto-capture | Pro only | ✅ |
| Interactive **Data Cleaner** (trim, currency strip, regex, split, dedupe, filter) | Pro only | ✅ |
| **SQL `INSERT`** script generator and multi-table **ZIP** batch export | Pro only | ✅ |
| **Saved Site Recipes** (reusable per-domain presets) | Pro only | ✅ |
| Billing model | **$0 Forever** | **$14.99 Once (Lifetime)** |

---

## Quick Local Build & Test

TableForge has **zero third-party `npm` dependencies** and requires only **Node.js 22+**.

```bash
# 1. Run unit tests (zero-dependency Node test runner)
npm test

# 2. Generate icons (optional, pre-generated under assets/icons/)
node scripts/generate-icons.mjs

# 3. Build store packages and copy core modules into site/core/
npm run build
```

### Build Outputs

Running `npm run build` outputs unminified, reviewer-ready store archives:

- `dist/tableforge-firefox-v1.0.0.zip`: Firefox Add-ons (AMO) submission package
- `dist/tableforge-edge-v1.0.0.zip`: Microsoft Edge Add-ons submission package
- `site/`: Static landing page, interactive live browser sandbox (`site/index.html`), and synced `site/core/` modules ready for GitHub Pages deployment

---

## Privacy & Merchant of Record

- **Privacy Policy:** [site/privacy.html](site/privacy.html): TableForge collects zero telemetry and retains zero personal data, webpage data, browsing history, or analytics. Only user-initiated Pro license key activation or validation communicates over HTTPS with our Merchant of Record license endpoint (`live.dodopayments.com` or backup `api.polar.sh`), with a 14-day offline grace cache.
- **Terms of Service:** [site/terms.html](site/terms.html): Covers Free and Pro Lifetime license terms and user responsibility for respecting target site terms.
- **Refund Policy:** [site/refund.html](site/refund.html): Try unlimited Free and the Live Sandbox before upgrading. Digital license key sales are final, except for activation defects, non-delivery, or duplicate charges handled via Dodo Payments.
- **Merchant of Record & Support:** Pro Lifetime checkout, license key issuance, global VAT/GST/sales tax compliance, and billing or delivery issue handling are managed by **Dodo Payments** (with **Polar.sh** supported as a backup provider).
