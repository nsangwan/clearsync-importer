import { privacyNotice } from "./feedback";
import { compileDeterministicBaselineSpec, applyNaturalLanguageSteering } from "../ai/compiler";
import { getPresetById } from "../datasets/presets";
import { runDeterministicPipeline } from "../pipeline/engine";
import { parseDelimitedText } from "../pipeline/parsers";
import { renderPageLayout, escapeHtml } from "./layout";
import { SUPPORT_EMAIL } from "./marketplace";

const reviewed = '<time datetime="2026-12-21">21 Dec 2026</time>';

export const proofStrip = `
  <aside class="proof-strip" aria-label="Sample receipts and policies">
    <span>Samples checked ${reviewed}</span>
    <a href="/receipts/european-apparel-shopify">Shopify sample receipt</a>
    <a href="/receipts/vendor-inventory-monday">monday.com sample receipt</a>
    <a href="/security">Security</a>
    <span>14-day 1-click refund</span>
  </aside>`;

export function renderSecurityPage() {
  return renderPageLayout({
    activePath: "/security",
    title: "Security & data handling — ClearSync",
    description: "How ClearSync processes imports and handles saved profiles.",
    bodyHtml: `<article class="doc-prose">
      <h1>Security &amp; data handling</h1>
      <h2>Zero training</h2>
      <p>We don’t use your imports to train AI models. Cloudflare Workers AI can process column headers and up to 25 sample rows to map or repair a feed.</p>
      <h2>Automatic cleanup</h2>
      <p>Interactive workspace sessions expire automatically after 24 hours, and you can clear your uploaded file and chat history immediately at any time with one click. ${privacyNotice} Saved mapping rules, column names and usage counts persist separately. You can delete saved profiles from your workspace.</p>
      <p>If you request an audit, our team receives your email address and summary counts, without spreadsheet rows.</p>
      <h2>Procurement</h2>
      <p>W-8BEN-E available on request. <a href="mailto:${SUPPORT_EMAIL}?subject=W-8BEN-E">Request the form</a> or read our <a href="/privacy">privacy policy</a>.</p>
    </article>`,
  });
}

export function renderReceipt(id: string) {
  const preset = getPresetById(id);
  if (!preset) return null;
  const { headers, rows } = parseDelimitedText(preset.rawCsv);
  const baseline = compileDeterministicBaselineSpec(headers, rows.slice(0, 25), preset.targetPlatform);
  const spec = applyNaturalLanguageSteering(baseline, preset.defaultInstruction, headers);
  const s = runDeterministicPipeline(rows, spec, preset.existingSnapshot).summary;
  const title = (preset.targetPlatform === "shopify" ? "Shopify" : "monday.com") + " sample receipt";
  return renderPageLayout({
    activePath: "/receipts/" + id,
    title: title + " — ClearSync",
    description: preset.subtitle,
    bodyHtml: `<article class="doc-prose">
      <h1>${title}</h1>
      <p>Sample checked ${reviewed} · Preview only. No changes were sent.</p>
      <p>${escapeHtml(preset.subtitle)}</p>
      <h2>${s.totalInputRows} rows reviewed</h2>
      <ul>
        <li>${s.createCount} to create, ${s.updateCount} to update, ${s.unchangedCount} unchanged</li>
        <li>${s.duplicatesMergedCount} duplicates merged, ${s.skippedByFilterCount} filtered out</li>
        <li>${s.quarantinedErrorCount} quarantined for review</li>
        <li>${s.protectedFieldsPreservedCount} existing fields protected</li>
      </ul>
      <h2>Import rules</h2>
      <p>${escapeHtml(preset.defaultInstruction)}</p>
      <a href="/">Clean a CSV</a>
    </article>`,
  });
}
