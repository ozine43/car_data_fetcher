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

const VARIANTS_PATH = path.join(__dirname, 'variants.json');
const VARIANT_SPECS_PATH = path.join(__dirname, 'variant_specs.json');
const VARIANT_SPECS_NDJSON_PATH = path.join(__dirname, 'variant_specs.ndjson');
const VARIANT_SPECS_PROGRESS_PATH = path.join(__dirname, 'variant_specs-progress.json');
const VARIANT_SPECS_HEADERS_PATH = path.join(__dirname, 'variant-specs-request-headers.txt');
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 4;
const CHECKPOINT_INTERVAL = Number(process.env.VARIANT_SPECS_CHECKPOINT_INTERVAL ?? '25');
const VARIANT_SPECS_LIMIT = Number(process.env.VARIANT_SPECS_LIMIT ?? '0');
const SHOULD_RESET = process.env.VARIANT_SPECS_RESET === '1';
const COOKIE_HEADER = process.env.VARIANT_SPECS_COOKIE ?? process.env.AUTO_DATA_COOKIE ?? '';
const ALLOWED_REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'cache-control',
  'cookie',
  'pragma',
  'priority',
  'referer',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'sec-fetch-user',
  'upgrade-insecure-requests',
  'user-agent',
]);

function slugifyKey(value) {
  return value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, ' ')
    .trim()
    .replace(/[_\s-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function normalizeWhitespace(value) {
  return value
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((part) => part.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ')
    .trim();
}

function extractCellText(cellHtml) {
  const prepared = (cellHtml ?? '').replace(/<br\s*\/?>/gi, '\n');
  const $ = cheerio.load(`<div>${prepared}</div>`);
  return normalizeWhitespace($('div').text());
}

function parseSpecsFromHtml(html) {
  const $ = cheerio.load(html);
  const table = $('table.cardetailsout.car2').first();
  const data = {};
  let currentSectionKey = null;

  table.find('tbody > tr').each((_, element) => {
    const row = $(element);

    if (row.hasClass('no')) {
      const sectionTitle = row.find('strong.car').first().text().trim();

      if (!sectionTitle) {
        return;
      }

      currentSectionKey = slugifyKey(sectionTitle);
      if (!data[currentSectionKey]) {
        data[currentSectionKey] = [];
      }
      return;
    }

    if (!currentSectionKey) {
      return;
    }

    const headerText = row.find('th').first().text().trim();
    const valueHtml = row.find('td').first().html();

    if (!headerText || valueHtml == null) {
      return;
    }

    const key = slugifyKey(headerText);
    const value = extractCellText(valueHtml);

    if (!key || !value) {
      return;
    }

    data[currentSectionKey].push({
      [key]: value,
    });
  });

  return data;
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

function looksLikeInlineHeader(line) {
  return /^[A-Za-z][A-Za-z-]*\s*:/.test(line);
}

function parseRequestHeaders(rawText) {
  const headers = {};
  const lines = rawText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  for (let index = 0; index < lines.length; index += 1) {
    const currentLine = lines[index];
    const lowerLine = currentLine.toLowerCase();

    if (lowerLine === 'request headers') {
      continue;
    }

    if (looksLikeInlineHeader(currentLine)) {
      const separatorIndex = currentLine.indexOf(':');
      const name = currentLine.slice(0, separatorIndex).trim().toLowerCase();
      const value = currentLine.slice(separatorIndex + 1).trim();

      if (ALLOWED_REQUEST_HEADERS.has(name) && value) {
        headers[name] = value;
      }
      continue;
    }

    const name = currentLine.toLowerCase();
    const value = lines[index + 1]?.trim() ?? '';

    if (ALLOWED_REQUEST_HEADERS.has(name) && value) {
      headers[name] = value;
      index += 1;
    }
  }

  return headers;
}

async function readRequestHeadersFile() {
  const rawText = await readTextFile(VARIANT_SPECS_HEADERS_PATH, '');

  if (!rawText.trim()) {
    return {};
  }

  return parseRequestHeaders(rawText);
}

async function resetArtifacts() {
  await Promise.all([
    rm(VARIANT_SPECS_PATH, { force: true }),
    rm(VARIANT_SPECS_NDJSON_PATH, { force: true }),
    rm(VARIANT_SPECS_PROGRESS_PATH, { force: true }),
  ]);
}

async function saveProgress(progress) {
  const nextProgress = {
    ...progress,
    updatedAt: new Date().toISOString(),
  };

  await writeFile(VARIANT_SPECS_PROGRESS_PATH, `${JSON.stringify(nextProgress, null, 2)}\n`, 'utf8');
}

async function appendVariantSpec(spec) {
  await appendFile(VARIANT_SPECS_NDJSON_PATH, `${JSON.stringify(spec)}\n`, 'utf8');
}

async function rebuildVariantSpecsJson() {
  const ndjson = await readTextFile(VARIANT_SPECS_NDJSON_PATH, '');
  const items = ndjson
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  await writeFile(VARIANT_SPECS_PATH, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
  return items.length;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url) {
  const fileHeaders = await readRequestHeadersFile();
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const headers = {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
        'accept-language': 'en-US,en;q=0.9',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        priority: 'u=0, i',
        'sec-ch-ua': '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'document',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-user': '?1',
        'upgrade-insecure-requests': '1',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
        ...fileHeaders,
      };

      if (COOKIE_HEADER) {
        headers.cookie = COOKIE_HEADER;
      }

      const response = await fetch(url, {
        headers,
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

function createVariantTasks(variantGroups) {
  return variantGroups.flatMap((group) =>
    group.variants.map((variant) => ({
      brandId: group.brandId,
      modelId: group.modelId,
      generationId: group.generationId,
      id: variant.id,
      url: variant.url,
    })),
  );
}

function createEmptyProgress(totalVariants) {
  return {
    totalVariants,
    completedVariantIds: [],
    failedVariants: [],
    lastProcessedVariantId: null,
    updatedAt: null,
  };
}

async function main() {
  if (SHOULD_RESET) {
    await resetArtifacts();
  }

  const variantGroups = await readJsonFile(VARIANTS_PATH, []);
  const allVariantTasks = createVariantTasks(variantGroups);
  const variantTasks = VARIANT_SPECS_LIMIT > 0 ? allVariantTasks.slice(0, VARIANT_SPECS_LIMIT) : allVariantTasks;
  const progress = await readJsonFile(VARIANT_SPECS_PROGRESS_PATH, createEmptyProgress(variantTasks.length));
  const completedVariantIds = new Set(progress.completedVariantIds ?? []);
  const failureMap = new Map((progress.failedVariants ?? []).map((item) => [item.id, item]));

  let processedSinceCheckpoint = 0;

  for (const [index, variant] of variantTasks.entries()) {
    if (completedVariantIds.has(variant.id)) {
      process.stdout.write(`[${index + 1}/${variantTasks.length}] Skipping ${variant.id}\n`);
      continue;
    }

    process.stdout.write(`[${index + 1}/${variantTasks.length}] Fetching ${variant.id}... `);

    try {
      const html = await fetchWithRetry(variant.url);
      const data = parseSpecsFromHtml(html);
      const record = {
        brandId: variant.brandId,
        modelId: variant.modelId,
        generationId: variant.generationId,
        id: variant.id,
        data,
      };

      await appendVariantSpec(record);

      completedVariantIds.add(variant.id);
      failureMap.delete(variant.id);
      progress.completedVariantIds = [...completedVariantIds];
      progress.failedVariants = [...failureMap.values()];
      progress.lastProcessedVariantId = variant.id;
      await saveProgress(progress);

      processedSinceCheckpoint += 1;
      if (processedSinceCheckpoint >= CHECKPOINT_INTERVAL) {
        const totalSpecs = await rebuildVariantSpecsJson();
        process.stdout.write(`${Object.keys(data).length} sections | checkpoint ${totalSpecs} specs\n`);
        processedSinceCheckpoint = 0;
      } else {
        process.stdout.write(`${Object.keys(data).length} sections\n`);
      }
    } catch (error) {
      failureMap.set(variant.id, {
        id: variant.id,
        brandId: variant.brandId,
        modelId: variant.modelId,
        generationId: variant.generationId,
        url: variant.url,
        error: error.message,
      });
      progress.failedVariants = [...failureMap.values()];
      progress.lastProcessedVariantId = variant.id;
      await saveProgress(progress);
      process.stdout.write(`failed: ${error.message}\n`);
    }

    await sleep(150);
  }

  const totalSpecs = await rebuildVariantSpecsJson();
  progress.completedVariantIds = [...completedVariantIds];
  progress.failedVariants = [...failureMap.values()];
  await saveProgress(progress);
  console.log(`Saved ${totalSpecs} variant specs to ${VARIANT_SPECS_PATH}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});