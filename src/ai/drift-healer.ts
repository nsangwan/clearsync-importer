import {
  getTargetSchema,
  type ColumnRemapDecision,
  type DriftHealReport,
  type PipelineSpec,
  type TargetFieldSpec,
} from "../types";
import { runDeterministicPipeline } from "../pipeline/engine";
import {
  keyName,
  keyPolicyForColumn,
  selectPrimaryKeyColumn,
  profileSampleColumns,
  scoreHeaderToTargetField,
  tokenizeHeader,
  type ColumnValueProfile,
} from "./compiler";

const SEMANTIC_CLUSTERS: string[][] = [
  ["sku", "ref", "reference", "article", "art", "nr", "code", "mpn", "part", "id", "item"],
  ["cost", "wholesale", "wholesaleprice", "buy", "net", "supplier", "unit"],
  ["price", "retail", "msrp", "rrp", "sell", "selling", "list"],
  ["qty", "quantity", "stock", "inventory", "hand", "avail", "available", "units", "count"],
  ["weight", "wt", "grams", "gram", "mass", "gross", "shipping", "kg", "oz"],
  ["variant", "options", "option", "color", "colour", "size", "style", "shade"],
  ["title", "name", "product", "designation", "item", "label"],
  ["description", "body", "details", "notes", "copy", "html", "remarks", "spec"],
  ["date", "eta", "restock", "delivery", "arrival", "lead", "ship"],
  ["vendor", "brand", "supplier", "manufacturer", "maker", "distributor"],
  ["status", "state", "lifecycle", "availability", "active"],
  ["warehouse", "depot", "location", "bin", "facility"],
  ["barcode", "ean", "upc", "gtin", "isbn"],
];

function computeHeaderSemanticSimilarity(oldHeader: string, newHeader: string): number {
  const oldTokens = tokenizeHeader(oldHeader);
  const newTokens = tokenizeHeader(newHeader);
  if (oldTokens.length === 0 || newTokens.length === 0) return 0;

  let directMatches = 0;
  let clusterMatches = 0;

  for (const ot of oldTokens) {
    if (newTokens.includes(ot)) {
      directMatches++;
      continue;
    }
    const matchingCluster = SEMANTIC_CLUSTERS.find((c) => c.includes(ot));
    if (matchingCluster && newTokens.some((nt) => matchingCluster.includes(nt))) {
      clusterMatches++;
    }
  }

  const denom = Math.max(oldTokens.length, newTokens.length);
  return ((directMatches * 1.0 + clusterMatches * 0.85) / denom) * 45;
}

function computeSignatureCompatibility(
  fields: TargetFieldSpec[],
  profile: ColumnValueProfile | undefined,
  oldHeader: string
): { bonus: number; detail: string } {
  if (!profile || profile.nonEmptyCount === 0) {
    return { bonus: 0, detail: "header semantics" };
  }

  // Check if old mapping was a slash-split variant column
  if (
    fields.some((f) => f.key === "option1_value" || f.key === "option2_value") &&
    fields.length >= 2 &&
    profile.slashPairRatio >= 0.4
  ) {
    return { bonus: 42, detail: `${Math.round(profile.slashPairRatio * 100)}% slash-delimited option values` };
  }

  const primaryType = fields[0]?.type;
  switch (primaryType) {
    case "money": {
      if (profile.moneyRatio >= 0.5) {
        const oldHasEur = /€|\beur\b/i.test(oldHeader);
        const currencyNote = profile.detectedCurrency ? ` (${profile.detectedCurrency})` : "";
        const currencyBonus = oldHasEur && profile.detectedCurrency === "EUR" ? 10 : 0;
        return {
          bonus: 36 + currencyBonus,
          detail: `${Math.round(profile.moneyRatio * 100)}% monetary cells${currencyNote}`,
        };
      }
      return { bonus: -25, detail: "non-monetary value distribution" };
    }
    case "integer": {
      if (profile.integerRatio >= 0.5 && profile.dateRatio < 0.3) {
        return { bonus: 34, detail: `${Math.round(profile.integerRatio * 100)}% integer stock quantities` };
      }
      return { bonus: -20, detail: "non-integer value distribution" };
    }
    case "weight_grams": {
      if (profile.weightRatio >= 0.4) {
        return { bonus: 40, detail: `${Math.round(profile.weightRatio * 100)}% weight-unit values` };
      }
      return { bonus: -15, detail: "no weight units detected" };
    }
    case "date": {
      if (profile.dateRatio >= 0.4) {
        return { bonus: 38, detail: `${Math.round(profile.dateRatio * 100)}% calendar/serial date values` };
      }
      return { bonus: -20, detail: "non-date values" };
    }
    case "sku": {
      if (profile.skuLikeRatio >= 0.5) {
        return { bonus: 32, detail: `${Math.round(profile.skuLikeRatio * 100)}% SKU-pattern identifiers` };
      }
      return { bonus: 0, detail: "alphanumeric identifiers" };
    }
    default: {
      return { bonus: 10, detail: "text column distribution" };
    }
  }
}

export interface HealDriftInput {
  spec: PipelineSpec;
  previousHeaders?: string[];
  newHeaders: string[];
  sampleRows: Record<string, string>[];
  ai?: Ai;
  modelName?: string;
  allowAi?: boolean;
  reserveAi?: (tokens: number) => Promise<boolean>;
}

/**
 * Self-Healing Schema Drift Detector & Auto-Remapper.
 * Detects renamed/reordered/added supplier columns, remaps PipelineSpec deterministically
 * (with optional Workers AI tie-breaking), and verifies 0 unexpected quarantines on sample rows.
 */
export async function healSchemaDrift(input: HealDriftInput): Promise<DriftHealReport> {
  const newHeaderSet = new Set(input.newHeaders);

  // Collect all source headers referenced by the existing PipelineSpec
  const referencedBySpec = new Map<string, Set<string>>();
  for (const m of input.spec.fieldMappings) {
    for (const col of m.sourceColumns) {
      const list = referencedBySpec.get(col) ?? new Set<string>();
      list.add(m.targetField);
      referencedBySpec.set(col, list);
    }
  }
  if (input.spec.shopifyVariantGrouping?.groupByColumn) {
    const gCol = input.spec.shopifyVariantGrouping.groupByColumn;
    const list = referencedBySpec.get(gCol) ?? new Set<string>();
    list.add("handle");
    referencedBySpec.set(gCol, list);
  }

  const baselineHeaders =
    input.previousHeaders && input.previousHeaders.length > 0
      ? input.previousHeaders
      : Array.from(referencedBySpec.keys());
  const baselineSet = new Set(baselineHeaders);

  const unchangedHeaders = input.newHeaders.filter((h) => baselineSet.has(h));
  const missingReferencedHeaders = Array.from(referencedBySpec.keys()).filter((h) => !newHeaderSet.has(h));
  const allMissingHeaders = baselineHeaders.filter((h) => !newHeaderSet.has(h));
  const addedHeaders = input.newHeaders.filter((h) => !baselineSet.has(h));

  const driftDetected = missingReferencedHeaders.length > 0 || addedHeaders.length > 0;
  const cappedSamples = input.sampleRows.slice(0, 25);
  const profiles = profileSampleColumns(input.newHeaders, cappedSamples);
  const schema = getTargetSchema(input.spec.targetPlatform);

  const healedSpec: PipelineSpec = JSON.parse(JSON.stringify(input.spec)) as PipelineSpec;
  const remappedColumns: ColumnRemapDecision[] = [];
  let healedBy: DriftHealReport["healedBy"] = "deterministic_signature";

  // Candidate pool for remapping: added headers + any newHeaders not already pinned by unchanged referenced mappings
  const pinnedUnchangedReferenced = new Set(
    Array.from(referencedBySpec.keys()).filter((h) => newHeaderSet.has(h))
  );
  const availableCandidateHeaders = input.newHeaders.filter((h) => !pinnedUnchangedReferenced.has(h));

  // Optional Workers AI hint dictionary { oldHeader: newHeader }
  const aiHintMap = new Map<string, string>();
  if (input.ai && input.allowAi !== false && missingReferencedHeaders.length > 0 && availableCandidateHeaders.length > 0) {
    try {
      const model = input.modelName || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
      const options = {
        messages: [
          {
            role: "system",
            content:
              'You remap drifted spreadsheet headers. Return ONLY JSON {"remaps": Record<missingOldHeader, exactNewHeader>} choosing only from candidateNewHeaders.',
          },
          {
            role: "user",
            content: JSON.stringify({
              missingHeaders: missingReferencedHeaders.map((oldH) => ({
                oldHeader: oldH,
                mappedToTargetFields: Array.from(referencedBySpec.get(oldH) ?? []),
              })),
              candidateNewHeaders: availableCandidateHeaders,
              sampleRows: cappedSamples.slice(0, 5),
            }),
          },
        ],
        temperature: 0.05,
        max_tokens: 500,
      };
      const estimate = Math.ceil(JSON.stringify(options.messages).length / 4) + options.max_tokens;
      if (input.reserveAi && !await input.reserveAi(estimate)) throw new Error("Monthly AI limit reached");
      const aiResp = (await input.ai.run(model as Parameters<Ai["run"]>[0], options)) as { response?: unknown };

      const rawText = typeof aiResp?.response === "string" ? aiResp.response : "";
      const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as { remaps?: Record<string, unknown> };
        if (parsed.remaps && typeof parsed.remaps === "object") {
          for (const [oldH, newH] of Object.entries(parsed.remaps)) {
            if (typeof newH === "string" && availableCandidateHeaders.includes(newH)) {
              aiHintMap.set(oldH, newH);
              healedBy = "workers_ai_plus_signature";
            }
          }
        }
      }
    } catch {
      // Deterministic signature + synonym scorer handles remapping without interruption
    }
  }

  // Score all (missingHeader, candidateNewHeader) pairs
  interface ScoredRemap {
    oldHeader: string;
    newHeader: string;
    targetFields: string[];
    rawScore: number;
    detail: string;
  }

  const scoredPairs: ScoredRemap[] = [];
  for (const oldH of missingReferencedHeaders) {
    const targetFieldKeys = Array.from(referencedBySpec.get(oldH) ?? []);
    if (targetFieldKeys.includes(input.spec.primaryKeyField)) {
      const key = selectPrimaryKeyColumn(availableCandidateHeaders, profiles);
      if (key) {
        scoredPairs.push({
          oldHeader: oldH, newHeader: key, targetFields: targetFieldKeys,
          rawScore: 200, detail: "primary key alias",
        });
      }
      continue;
    }
    const targetFieldSpecs = targetFieldKeys
      .map((k) => schema.find((s) => s.key === k))
      .filter((x): x is TargetFieldSpec => Boolean(x));

    for (const candH of availableCandidateHeaders) {
      const prof = profiles.get(candH);
      let targetSynScore = 0;
      for (const tf of targetFieldSpecs) {
        if (tf.key === "price" && targetFieldKeys.includes("cost_per_item")) continue;
        targetSynScore = Math.max(targetSynScore, scoreHeaderToTargetField(candH, prof, tf));
      }

      // Similarity and sample types alone cannot supply a required value.
      if (input.spec.targetPlatform === "shopify" && !targetSynScore &&
          targetFieldSpecs.some(f => f.required || f.key === "cost_per_item")) continue;
      const headerSim = computeHeaderSemanticSimilarity(oldH, candH);
      const sig = computeSignatureCompatibility(targetFieldSpecs, prof, oldH);
      const aiBonus = aiHintMap.get(oldH) === candH ? 30 : 0;
      const total = targetSynScore * 0.65 + headerSim + sig.bonus + aiBonus;

      if (total >= 32) {
        scoredPairs.push({
          oldHeader: oldH,
          newHeader: candH,
          targetFields: targetFieldKeys,
          rawScore: total,
          detail: sig.detail,
        });
      }
    }
  }

  scoredPairs.sort((a, b) => b.rawScore - a.rawScore);

  const assignedOld = new Set<string>();
  const assignedNew = new Set<string>();
  const remapLookup = new Map<string, string>();

  for (const pair of scoredPairs) {
    if (assignedOld.has(pair.oldHeader) || assignedNew.has(pair.newHeader)) continue;
    assignedOld.add(pair.oldHeader);
    assignedNew.add(pair.newHeader);
    remapLookup.set(pair.oldHeader, pair.newHeader);

    const confidence = Math.min(0.99, Math.max(0.62, Math.round((pair.rawScore / 125) * 100) / 100));
    remappedColumns.push({
      oldHeader: pair.oldHeader,
      newHeader: pair.newHeader,
      targetFields: pair.targetFields,
      confidence,
      reason: `Matched ${pair.targetFields.join(" + ")} via ${pair.detail}`,
    });
  }

  // Rewrite PipelineSpec with remapped headers
  for (const m of healedSpec.fieldMappings) {
    const oldSource = m.sourceColumns[0];
    m.sourceColumns = m.sourceColumns.map((col) => remapLookup.get(col) ?? col);

    if (m.targetField === "price" && m.sourceColumns.length === 1 &&
        keyName(m.sourceColumns[0]) === "sale_price" && oldSource !== m.sourceColumns[0]) {
      const regular = input.newHeaders.find(h => keyName(h) === "regular_price");
      if (regular) m.sourceColumns.push(regular);
    }
    const firstCol = m.sourceColumns[0];
    if (m.targetField === healedSpec.primaryKeyField && firstCol !== oldSource) {
      const policy = keyPolicyForColumn(firstCol);
      if (policy.caseFold !== keyPolicyForColumn(oldSource).caseFold) {
        healedSpec.keyNormalization = policy;
        const normalize = m.transforms.find(t => t.kind === "normalize_sku");
        if (normalize) Object.assign(normalize, policy);
      }
    }
    // Update defaultSourceCurrency if the drifted money header changed currency hint
    const prof = firstCol ? profiles.get(firstCol) : undefined;
    if (prof?.detectedCurrency) {
      for (const t of m.transforms) {
        if (t.kind === "parse_money") {
          t.defaultSourceCurrency = prof.detectedCurrency;
        }
      }
    }
  }

  for (const rf of healedSpec.rowFilters) {
    if (remapLookup.has(rf.fieldOrColumn)) {
      rf.fieldOrColumn = remapLookup.get(rf.fieldOrColumn)!;
    }
  }

  if (
    healedSpec.shopifyVariantGrouping?.groupByColumn &&
    remapLookup.has(healedSpec.shopifyVariantGrouping.groupByColumn)
  ) {
    healedSpec.shopifyVariantGrouping.groupByColumn = remapLookup.get(
      healedSpec.shopifyVariantGrouping.groupByColumn
    );
  }

  if (remappedColumns.length > 0) {
    healedSpec.compiledBy = "drift_healer";
    healedSpec.notes = [
      ...healedSpec.notes,
      ...remappedColumns.map(
        (r) =>
          `Self-healed header drift: "${r.oldHeader}" -> "${r.newHeader}" (${Math.round(r.confidence * 100)}% confidence).`
      ),
    ];
  }

  const unmappedFields: string[] = [];
  for (const oldH of missingReferencedHeaders) {
    if (!remapLookup.has(oldH)) {
      for (const tf of referencedBySpec.get(oldH) ?? []) {
        unmappedFields.push(tf);
      }
    }
  }

  const addedIgnoredColumns = addedHeaders.filter((h) => !assignedNew.has(h));

  // Verify healed spec against sample rows
  const verificationRun = runDeterministicPipeline(cappedSamples, healedSpec, []);
  const schemaQuarantines = verificationRun.quarantinedRows.filter((q) =>
    q.errors.some(
      (e) => e.code === "REQUIRED_FIELD_MISSING" || e.code === "MISSING_PRIMARY_KEY"
    )
  );

  const verifiedZeroUnexpectedQuarantines =
    unmappedFields.length === 0 &&
    (cappedSamples.length === 0 ||
      (verificationRun.summary.uniqueValidKeysCount > 0 && schemaQuarantines.length === 0));

  return {
    driftDetected,
    unchangedHeaders,
    missingHeaders: allMissingHeaders,
    addedHeaders,
    remappedColumns,
    addedIgnoredColumns,
    unmappedFields,
    sampleVerification: {
      testedRows: cappedSamples.length,
      validRows:
        verificationRun.summary.createCount +
        verificationRun.summary.updateCount +
        verificationRun.summary.unchangedCount,
      quarantinedRows: verificationRun.summary.quarantinedErrorCount,
      verifiedZeroUnexpectedQuarantines,
    },
    healedSpec,
    healedBy,
  };
}
