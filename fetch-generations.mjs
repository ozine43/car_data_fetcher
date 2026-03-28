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

const MODELS_PATH = path.join(__dirname, 'models.json');
const GENERATIONS_PATH = path.join(__dirname, 'generations.json');
const GENERATIONS_NDJSON_PATH = path.join(__dirname, 'generations.ndjson');
const GENERATIONS_PROGRESS_PATH = path.join(__dirname, 'generations-progress.json');
const BASE_URL = 'https://www.auto-data.net';
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 4;
const CHECKPOINT_INTERVAL = Number(process.env.GENERATION_CHECKPOINT_INTERVAL ?? '25');
const GENERATION_LIMIT = Number(process.env.GENERATION_LIMIT ?? '0');
const SHOULD_RESET = process.env.GENERATION_RESET === '1';

function toAbsoluteUrl(value) {
  if (!value) {
    return null;
  }

  return new URL(value, BASE_URL).toString();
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

function parseBodyTypes(rawText) {
  const normalized = rawText.replace(/\u00a0/g, ' ').trim();

  if (!normalized) {
    return [];
  }

  return normalized
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

function parseGenerationsFromHtml(html, brandId, modelId) {
  const $ = cheerio.load(html);
  const generations = [];

  $('table#generr tr[id]').each((_, element) => {
    const row = $(element);
    const id = row.attr('id')?.trim() ?? '';

    if (!id) {
      return;
    }

    const titleLink = row.find('th.i a.position').first();
    const detailLink = row.find('td.i a.position').first();

    const name = titleLink.find('strong.tit').first().text().trim();
    const url = toAbsoluteUrl(titleLink.attr('href')?.trim() ?? null);
    const image = toAbsoluteUrl(titleLink.find('img').attr('src')?.trim() ?? null);
    const yearText = detailLink.find('strong.cur, strong.end').first().text();
    const bodyTypes = parseBodyTypes(detailLink.find('strong.chas').first().text());
    const { sop, eop } = parseProductionYears(yearText);

    generations.push({
      brandId,
      modelId,
      id,
      name,
      bodyType: bodyTypes,
      url,
      image,
      sop,
      eop,
    });
  });

  return generations;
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
    rm(GENERATIONS_PATH, { force: true }),
    rm(GENERATIONS_NDJSON_PATH, { force: true }),
    rm(GENERATIONS_PROGRESS_PATH, { force: true }),
  ]);
}

async function saveProgress(progress) {
  const nextProgress = {
    ...progress,
    updatedAt: new Date().toISOString(),
  };

  await writeFile(GENERATIONS_PROGRESS_PATH, `${JSON.stringify(nextProgress, null, 2)}\n`, 'utf8');
}

async function appendGenerations(generations) {
  if (generations.length === 0) {
    return;
  }

  const payload = `${generations.map((item) => JSON.stringify(item)).join('\n')}\n`;
  await appendFile(GENERATIONS_NDJSON_PATH, payload, 'utf8');
}

async function rebuildGenerationsJson() {
  const ndjson = await readTextFile(GENERATIONS_NDJSON_PATH, '');
  const items = ndjson
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  await writeFile(GENERATIONS_PATH, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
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

function createEmptyProgress(totalModels) {
  return {
    totalModels,
    completedModelIds: [],
    failedModels: [],
    lastProcessedModelId: null,
    updatedAt: null,
  };
}

async function main() {
  if (SHOULD_RESET) {
    await resetArtifacts();
  }

  const allModels = await readJsonFile(MODELS_PATH, []);
  const models = GENERATION_LIMIT > 0 ? allModels.slice(0, GENERATION_LIMIT) : allModels;
  const progress = await readJsonFile(GENERATIONS_PROGRESS_PATH, createEmptyProgress(models.length));
  const completedModelIds = new Set(progress.completedModelIds ?? []);
  const failureMap = new Map((progress.failedModels ?? []).map((item) => [item.modelId, item]));

  let processedSinceCheckpoint = 0;

  for (const [index, model] of models.entries()) {
    if (completedModelIds.has(model.id)) {
      process.stdout.write(`[${index + 1}/${models.length}] Skipping ${model.name} (${model.id})\n`);
      continue;
    }

    process.stdout.write(`[${index + 1}/${models.length}] Fetching ${model.name} (${model.id})... `);

    try {
      const html = await fetchWithRetry(model.url);
      const generations = parseGenerationsFromHtml(html, model.brandId, model.id);

      await appendGenerations(generations);

      completedModelIds.add(model.id);
      failureMap.delete(model.id);
      progress.completedModelIds = [...completedModelIds];
      progress.failedModels = [...failureMap.values()];
      progress.lastProcessedModelId = model.id;

      await saveProgress(progress);

      processedSinceCheckpoint += 1;
      if (processedSinceCheckpoint >= CHECKPOINT_INTERVAL) {
        const totalGenerations = await rebuildGenerationsJson();
        process.stdout.write(`${generations.length} generations | checkpoint ${totalGenerations} generations\n`);
        processedSinceCheckpoint = 0;
      } else {
        process.stdout.write(`${generations.length} generations\n`);
      }
    } catch (error) {
      failureMap.set(model.id, {
        modelId: model.id,
        brandId: model.brandId,
        url: model.url,
        error: error.message,
      });
      progress.failedModels = [...failureMap.values()];
      progress.lastProcessedModelId = model.id;
      await saveProgress(progress);
      process.stdout.write(`failed: ${error.message}\n`);
    }

    await sleep(150);
  }

  const totalGenerations = await rebuildGenerationsJson();
  progress.completedModelIds = [...completedModelIds];
  progress.failedModels = [...failureMap.values()];
  await saveProgress(progress);
  console.log(`Saved ${totalGenerations} generations to ${GENERATIONS_PATH}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});