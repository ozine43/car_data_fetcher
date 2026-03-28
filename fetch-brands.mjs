import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as cheerio from 'cheerio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRANDS_PATH = path.join(__dirname, 'brands.json');
const BASE_URL = 'https://www.auto-data.net';
const ALL_BRANDS_URL = `${BASE_URL}/en/allbrands`;

function toAbsoluteUrl(value) {
  if (!value) {
    return null;
  }

  return new URL(value, BASE_URL).toString();
}

function parseBrandId(brandUrl) {
  const match = brandUrl.match(/-brand-(\d+)$/);
  return match ? match[1] : null;
}

function parseBrandsFromHtml(html) {
  const $ = cheerio.load(html);
  const brands = [];

  $('a.marki_blok').each((_, element) => {
    const link = $(element);
    const href = link.attr('href')?.trim() ?? '';
    const id = parseBrandId(href);

    if (!id) {
      return;
    }

    const name = link.find('strong').first().text().trim();
    const image = toAbsoluteUrl(link.find('img').attr('src')?.trim() ?? null);
    const url = toAbsoluteUrl(href);

    brands.push({
      id,
      name,
      image,
      url,
    });
  });

  return brands;
}

async function fetchBrandsPage() {
  const response = await fetch(ALL_BRANDS_URL, {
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
      'sec-fetch-site': 'same-origin',
      'sec-fetch-user': '?1',
      'upgrade-insecure-requests': '1',
      referer: 'https://www.auto-data.net/en/leapmotor-brand-332',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.text();
}

async function main() {
  const html = await fetchBrandsPage();
  const brands = parseBrandsFromHtml(html);

  await writeFile(BRANDS_PATH, `${JSON.stringify(brands, null, 2)}\n`, 'utf8');
  console.log(`Saved ${brands.length} brands to ${BRANDS_PATH}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});