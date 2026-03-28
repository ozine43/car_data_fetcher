import {
  access,
  mkdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRANDS_PATH = path.join(__dirname, 'brands.json');
const OUTPUT_DIR = path.join(__dirname, 'brands_logos');
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 3;
const DOWNLOAD_LIMIT = Number(process.env.BRAND_IMAGE_LIMIT ?? '0');
const OVERWRITE = process.env.BRAND_IMAGE_OVERWRITE === '1';

function getFileExtension(imageUrl, contentType) {
  const pathname = new URL(imageUrl).pathname;
  const explicitExtension = path.extname(pathname);

  if (explicitExtension) {
    return explicitExtension.toLowerCase();
  }

  if (contentType?.includes('image/png')) {
    return '.png';
  }

  if (contentType?.includes('image/webp')) {
    return '.webp';
  }

  if (contentType?.includes('image/jpeg')) {
    return '.jpg';
  }

  if (contentType?.includes('image/svg+xml')) {
    return '.svg';
  }

  return '.img';
}

function getOutputFileName(imageUrl, fallbackId, contentType) {
  const pathname = new URL(imageUrl).pathname;
  const baseName = path.basename(pathname);

  if (baseName) {
    return baseName;
  }

  return `${fallbackId}${getFileExtension(imageUrl, contentType)}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function fetchWithRetry(url) {
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.9,tr;q=0.8',
          'cache-control': 'no-cache',
          pragma: 'no-cache',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return response;
    } catch (error) {
      lastError = error;
      await sleep(1000 * attempt);
    }
  }

  throw lastError;
}

async function main() {
  if (!(await fileExists(BRANDS_PATH))) {
    throw new Error(`brands.json not found at ${BRANDS_PATH}. Run fetch:brands first or place the file in the project root.`);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });

  const allBrands = JSON.parse(await readFile(BRANDS_PATH, 'utf8'));
  const brands = DOWNLOAD_LIMIT > 0 ? allBrands.slice(0, DOWNLOAD_LIMIT) : allBrands;

  for (const [index, brand] of brands.entries()) {
    if (!brand.image) {
      process.stdout.write(`[${index + 1}/${brands.length}] Skipping ${brand.name} (${brand.id}) - no image\n`);
      continue;
    }

    process.stdout.write(`[${index + 1}/${brands.length}] Downloading ${brand.name} (${brand.id})... `);

    try {
      const response = await fetchWithRetry(brand.image);
      const outputFileName = getOutputFileName(
        brand.image,
        brand.id,
        response.headers.get('content-type'),
      );
      const outputPath = path.join(OUTPUT_DIR, outputFileName);

      if (!OVERWRITE && (await fileExists(outputPath))) {
        process.stdout.write(`exists\n`);
        continue;
      }

      const arrayBuffer = await response.arrayBuffer();
      await writeFile(outputPath, Buffer.from(arrayBuffer));
      process.stdout.write(`${path.basename(outputPath)}\n`);
    } catch (error) {
      process.stdout.write(`failed: ${error.message}\n`);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});