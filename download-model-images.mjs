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

const MODELS_PATH = path.join(__dirname, 'models.json');
const OUTPUT_DIR = path.join(__dirname, 'models_images');
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 3;
const DOWNLOAD_LIMIT = Number(process.env.MODEL_IMAGE_LIMIT ?? '0');
const OVERWRITE = process.env.MODEL_IMAGE_OVERWRITE === '1';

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

function toFullImageUrl(imageUrl) {
  const parsedUrl = new URL(imageUrl);
  parsedUrl.pathname = parsedUrl.pathname.replace('_thumb', '');
  return parsedUrl.toString();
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

async function main() {
  if (!(await fileExists(MODELS_PATH))) {
    throw new Error(`models.json not found at ${MODELS_PATH}. Run fetch:models first or place the file in the project root.`);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });

  const allModels = JSON.parse(await readFile(MODELS_PATH, 'utf8'));
  const models = DOWNLOAD_LIMIT > 0 ? allModels.slice(0, DOWNLOAD_LIMIT) : allModels;

  for (const [index, model] of models.entries()) {
    if (!model.image) {
      process.stdout.write(`[${index + 1}/${models.length}] Skipping ${model.name} (${model.id}) - no image\n`);
      continue;
    }

    process.stdout.write(`[${index + 1}/${models.length}] Downloading ${model.name} (${model.id})... `);

    try {
      const fullImageUrl = toFullImageUrl(model.image);
      const fullResult = await downloadImage(fullImageUrl);

      process.stdout.write(`${path.relative(OUTPUT_DIR, fullResult.outputPath)} (${fullResult.status})\n`);
    } catch (error) {
      process.stdout.write(`failed: ${error.message}\n`);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});