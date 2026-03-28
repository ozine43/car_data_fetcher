import {
  appendFile,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as cheerio from 'cheerio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GENERATIONS_PATH = path.join(__dirname, 'generations.json');
const VARIANTS_PATH = path.join(__dirname, 'variants.json');
const VARIANTS_NDJSON_PATH = path.join(__dirname, 'variants.ndjson');
const VARIANTS_PROGRESS_PATH = path.join(__dirname, 'variants-progress.json');
const BASE_URL = 'https://www.auto-data.net';
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 4;
const CHECKPOINT_INTERVAL = Number(process.env.VARIANT_CHECKPOINT_INTERVAL ?? '25');
const VARIANT_LIMIT = Number(process.env.VARIANT_LIMIT ?? '0');
const SHOULD_RESET = process.env.VARIANT_RESET === '1';

function toAbsoluteUrl(value, prefix = '') {
  if (!value) {
    return null;
  }

  if (/^https?:\/\//i.test(value)) {
    return value;
  }

  const normalized = prefix ? `${prefix}${value}` : value;
  return new URL(normalized, BASE_URL).toString();
}

function parseProductionYears(rawText) {
  const normalized = rawText.replace(/\u00a0/g, ' ').trim();

  if (!normalized) {
    return { sop: null, eop: null };
  }

  const match = normalized.match(/^(\d{4})\s*-\s*(\d{4})?$/);
  if (!match) {
    return { sop: null, eop: null };
  }

  return {
    sop: match[1] ?? null,
    eop: match[2] ?? null,
  };
}

function parseVariantId(variantUrl) {
  const match = variantUrl.match(/-(\d+)$/);
  return match ? match[1] : null;
}

function parseGalleryImages(html) {
  const assignedImages = [...html.matchAll(/\bbigs\[(\d+)\]\s*=\s*"([^"]+)"\s*;/g)]
    .sort((left, right) => Number(left[1]) - Number(right[1]))
    .map((match) => match[2].trim())
    .filter(Boolean)
    .map((value) => toAbsoluteUrl(value, '/images/'));

  if (assignedImages.length > 0) {
    return [...new Set(assignedImages)];
  }

  const bigsMatch = html.match(/\bbigs\s*=\s*(\[[\s\S]*?\])/);
  if (!bigsMatch) {
    return [];
  }

  try {
    const parsed = JSON.parse(bigsMatch[1]);
    return [...new Set(
      parsed
        .filter((value) => typeof value === 'string' && value.trim())
        .map((value) => toAbsoluteUrl(value.trim(), '/images/')),
    )];
  } catch {
    return [];
  }
}

function parseVariantsFromHtml(html) {
  const $ = cheerio.load(html);

  return $('table.carlist tbody tr.i').toArray().map((element) => {
    const row = $(element);
    const link = row.find('th.i a').first();
    const href = link.attr('href')?.trim() ?? '';
    const id = parseVariantId(href);
    const name = link.find('span.tit').first().text().trim();
    const yearsText = link.find('span.cur, span.end').first().text();
    const { sop, eop } = parseProductionYears(yearsText);

    return {
      id,
      name,
      url: toAbsoluteUrl(href),
      sop,
      eop,
    };
  }).filter((variant) => variant.id && variant.name && variant.url);
}

function parseVariantGroup(html, generation) {
  return {
    brandId: generation.brandId,
    modelId: generation.modelId,
    generationId: generation.id,
    images: parseGalleryImages(html),
    variants: parseVariantsFromHtml(html),
  };
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return fallback;
    }

    throw error;
  }
}

async function readTextFile(filePath, fallback) {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return fallback;
    }

    throw error;
  }
}

async function resetArtifacts() {
  await Promise.all([
    rm(VARIANTS_PATH, { force: true }),
    rm(VARIANTS_NDJSON_PATH, { force: true }),
    rm(VARIANTS_PROGRESS_PATH, { force: true }),
  ]);
}

async function saveProgress(progress) {
  const nextProgress = {
    ...progress,
    updatedAt: new Date().toISOString(),
  };

  await writeFile(VARIANTS_PROGRESS_PATH, `${JSON.stringify(nextProgress, null, 2)}\n`, 'utf8');
}

async function appendVariantGroup(variantGroup) {
  await appendFile(VARIANTS_NDJSON_PATH, `${JSON.stringify(variantGroup)}\n`, 'utf8');
}

async function rebuildVariantsJson() {
  const ndjson = await readTextFile(VARIANTS_NDJSON_PATH, '');
  const items = ndjson
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  await writeFile(VARIANTS_PATH, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
  return items.length;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url) {
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
          'accept-language': 'en-US,en;q=0.9,tr;q=0.8,fa;q=0.7,el;q=0.6',
          'cache-control': 'no-cache',
          pragma: 'no-cache',
          priority: 'u=0, i',
          'sec-ch-ua': '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"',
          'sec-ch-ua-mobile': '?0',
          'sec-ch-ua-platform': '"macOS"',
          'sec-fetch-dest': 'document',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-site': 'none',
          'sec-fetch-user': '?1',
          'upgrade-insecure-requests': '1',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return await response.text();
    } catch (error) {
      lastError = error;
      await sleep(1000 * attempt);
    }
  }

  throw lastError;
}

function createEmptyProgress(totalGenerations) {
  return {
    totalGenerations,
    completedGenerationIds: [],
    failedGenerations: [],
    lastProcessedGenerationId: null,
    updatedAt: null,
  };
}

async function main() {
  if (SHOULD_RESET) {
    await resetArtifacts();
  }

  const allGenerations = await readJsonFile(GENERATIONS_PATH, []);
  const generations = VARIANT_LIMIT > 0 ? allGenerations.slice(0, VARIANT_LIMIT) : allGenerations;
  const progress = await readJsonFile(VARIANTS_PROGRESS_PATH, createEmptyProgress(generations.length));
  const completedGenerationIds = new Set(progress.completedGenerationIds ?? []);
  const failureMap = new Map((progress.failedGenerations ?? []).map((item) => [item.generationId, item]));

  let processedSinceCheckpoint = 0;

  for (const [index, generation] of generations.entries()) {
    if (completedGenerationIds.has(generation.id)) {
      process.stdout.write(`[${index + 1}/${generations.length}] Skipping ${generation.name} (${generation.id})\n`);
      continue;
    }

    process.stdout.write(`[${index + 1}/${generations.length}] Fetching ${generation.name} (${generation.id})... `);

    try {
      const html = await fetchWithRetry(generation.url);
      const variantGroup = parseVariantGroup(html, generation);

      await appendVariantGroup(variantGroup);

      completedGenerationIds.add(generation.id);
      failureMap.delete(generation.id);
      progress.completedGenerationIds = [...completedGenerationIds];
      progress.failedGenerations = [...failureMap.values()];
      progress.lastProcessedGenerationId = generation.id;
      await saveProgress(progress);

      processedSinceCheckpoint += 1;
      if (processedSinceCheckpoint >= CHECKPOINT_INTERVAL) {
        const totalGroups = await rebuildVariantsJson();
        process.stdout.write(`${variantGroup.variants.length} variants | checkpoint ${totalGroups} generation groups\n`);
        processedSinceCheckpoint = 0;
      } else {
        process.stdout.write(`${variantGroup.variants.length} variants\n`);
      }
    } catch (error) {
      failureMap.set(generation.id, {
        generationId: generation.id,
        brandId: generation.brandId,
        modelId: generation.modelId,
        url: generation.url,
        error: error.message,
      });
      progress.failedGenerations = [...failureMap.values()];
      progress.lastProcessedGenerationId = generation.id;
      await saveProgress(progress);
      process.stdout.write(`failed: ${error.message}\n`);
    }

    await sleep(150);
  }

  const totalGroups = await rebuildVariantsJson();
  progress.completedGenerationIds = [...completedGenerationIds];
  progress.failedGenerations = [...failureMap.values()];
  await saveProgress(progress);
  console.log(`Saved ${totalGroups} generation groups to ${VARIANTS_PATH}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});