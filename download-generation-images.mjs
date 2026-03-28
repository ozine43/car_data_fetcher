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

const GENERATIONS_PATH = path.join(__dirname, 'generations.json');
const OUTPUT_DIR = path.join(__dirname, 'generations_images');
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 3;
const DOWNLOAD_LIMIT = Number(process.env.GENERATION_IMAGE_LIMIT ?? '0');
const OVERWRITE = process.env.GENERATION_IMAGE_OVERWRITE === '1';

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()))];
}

function hasImagesArray(generation) {
  return Array.isArray(generation.images) && uniqueStrings(generation.images).length > 0;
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

function getRelativeImagePath(imageUrl) {
  const pathname = new URL(imageUrl).pathname;
  const marker = '/images/';
  const markerIndex = pathname.indexOf(marker);

  if (markerIndex >= 0) {
    return pathname.slice(markerIndex + marker.length);
  }

  return path.basename(pathname);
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

async function downloadImage(imageUrl) {
  const relativePath = getRelativeImagePath(imageUrl);
  const outputPath = path.join(OUTPUT_DIR, relativePath);

  if (!OVERWRITE && (await fileExists(outputPath))) {
    return { status: 'exists', outputPath };
  }

  await mkdir(path.dirname(outputPath), { recursive: true });
  const response = await fetchWithRetry(imageUrl);
  const arrayBuffer = await response.arrayBuffer();
  await writeFile(outputPath, Buffer.from(arrayBuffer));

  return { status: 'downloaded', outputPath };
}

function getGenerationImageUrls(generation) {
  if (hasImagesArray(generation)) {
    return uniqueStrings(generation.images);
  }

  return [];
}

async function main() {
  if (!(await fileExists(GENERATIONS_PATH))) {
    throw new Error(`generations.json not found at ${GENERATIONS_PATH}. Run fetch:generations first or place the file in the project root.`);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });

  const allGenerations = JSON.parse(await readFile(GENERATIONS_PATH, 'utf8'));
  const generations = DOWNLOAD_LIMIT > 0 ? allGenerations.slice(0, DOWNLOAD_LIMIT) : allGenerations;

  const generationsMissingImages = generations.filter((generation) => !hasImagesArray(generation));
  if (generationsMissingImages.length > 0) {
    throw new Error(
      `generations.json does not contain a populated images array for ${generationsMissingImages.length} generation record(s). Run npm run normalize:variants first.`,
    );
  }

  for (const [index, generation] of generations.entries()) {
    const imageUrls = getGenerationImageUrls(generation);

    process.stdout.write(`[${index + 1}/${generations.length}] Downloading ${generation.name} (${generation.id})... `);

    try {
      const results = [];

      for (const imageUrl of imageUrls) {
        const result = await downloadImage(imageUrl);
        results.push(`${path.relative(OUTPUT_DIR, result.outputPath)} (${result.status})`);
      }

      process.stdout.write(`${results.join(', ')}\n`);
    } catch (error) {
      process.stdout.write(`failed: ${error.message}\n`);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});