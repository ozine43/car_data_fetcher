import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as cheerio from 'cheerio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRANDS_PATH = path.join(__dirname, 'brands.json');
const MODELS_PATH = path.join(__dirname, 'models.json');
const BASE_URL = 'https://www.auto-data.net';

function toAbsoluteUrl(value) {
  if (!value) {
    return null;
  }

  return new URL(value, BASE_URL).toString();
}

function parseModelId(modelUrl) {
  const match = modelUrl.match(/-model-(\d+)$/);
  return match ? match[1] : null;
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

function parseModelsFromHtml(html, brandId) {
  const $ = cheerio.load(html);
  const models = [];

  $('ul.modelite a.modeli').each((_, element) => {
    const link = $(element);
    const href = link.attr('href')?.trim() ?? '';
    const id = parseModelId(href);

    if (!id) {
      return;
    }

    const name = link.find('strong').first().text().trim();
    const url = toAbsoluteUrl(href);
    const image = toAbsoluteUrl(link.find('img').attr('src')?.trim() ?? null);
    const yearText = link.find('div.greencolor, div.redcolor').first().text();
    const { sop, eop } = parseProductionYears(yearText);

    models.push({
      brandId,
      id,
      name,
      url,
      image,
      sop,
      eop,
    });
  });

  return models;
}

async function fetchBrandPage(brandId) {
  const response = await fetch(`${BASE_URL}/en/brand-${brandId}`, {
    headers: {
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9,tr;q=0.8',
      'cache-control': 'no-cache',
      pragma: 'no-cache',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.text();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const brands = JSON.parse(await readFile(BRANDS_PATH, 'utf8'));
  const allModels = [];

  for (const [index, brand] of brands.entries()) {
    process.stdout.write(`[${index + 1}/${brands.length}] Fetching ${brand.name} (${brand.id})... `);

    try {
      const html = await fetchBrandPage(brand.id);
      const models = parseModelsFromHtml(html, brand.id);
      allModels.push(...models);
      process.stdout.write(`${models.length} models\n`);
    } catch (error) {
      process.stdout.write(`failed: ${error.message}\n`);
    }

    await sleep(200);
  }

  await writeFile(MODELS_PATH, `${JSON.stringify(allModels, null, 2)}\n`, 'utf8');
  console.log(`Saved ${allModels.length} models to ${MODELS_PATH}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});