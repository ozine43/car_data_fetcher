import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GENERATIONS_PATH = path.join(__dirname, 'generations.json');
const VARIANTS_PATH = path.join(__dirname, 'variants.json');
const GENERATIONS_BACKUP_PATH = path.join(__dirname, 'generations.backup.json');
const VARIANTS_BACKUP_PATH = path.join(__dirname, 'variants.backup.json');

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()))];
}

async function readJsonFile(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

async function backupFile(sourcePath, backupPath) {
  await copyFile(sourcePath, backupPath);
}

function normalizeGenerations(generations, variantGroups) {
  const imagesByGenerationId = new Map(
    variantGroups.map((group) => [group.generationId, uniqueStrings(group.images ?? [])]),
  );

  return generations.map((generation) => {
    const { image, ...restGeneration } = generation;
    const incomingImages = imagesByGenerationId.get(generation.id) ?? [];
    const mergedImages = uniqueStrings([image, ...(generation.images ?? []), ...incomingImages]);

    if (mergedImages.length === 0) {
      return restGeneration;
    }

    return {
      ...restGeneration,
      images: mergedImages,
    };
  });
}

function flattenVariants(variantGroups) {
  return variantGroups.flatMap((group) =>
    (group.variants ?? []).map((variant) => ({
      brandId: group.brandId,
      modelId: group.modelId,
      generationId: group.generationId,
      id: variant.id,
      name: variant.name,
      url: variant.url,
      sop: variant.sop ?? null,
      eop: variant.eop ?? null,
    })),
  );
}

async function main() {
  const [generations, variantGroups] = await Promise.all([
    readJsonFile(GENERATIONS_PATH),
    readJsonFile(VARIANTS_PATH),
  ]);

  await Promise.all([
    backupFile(GENERATIONS_PATH, GENERATIONS_BACKUP_PATH),
    backupFile(VARIANTS_PATH, VARIANTS_BACKUP_PATH),
  ]);

  const normalizedGenerations = normalizeGenerations(generations, variantGroups);
  const flattenedVariants = flattenVariants(variantGroups);

  await Promise.all([
    writeFile(GENERATIONS_PATH, `${JSON.stringify(normalizedGenerations, null, 2)}\n`, 'utf8'),
    writeFile(VARIANTS_PATH, `${JSON.stringify(flattenedVariants, null, 2)}\n`, 'utf8'),
  ]);

  console.log(`Updated ${normalizedGenerations.length} generations and ${flattenedVariants.length} flattened variants.`);
  console.log(`Backups saved to ${GENERATIONS_BACKUP_PATH} and ${VARIANTS_BACKUP_PATH}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});