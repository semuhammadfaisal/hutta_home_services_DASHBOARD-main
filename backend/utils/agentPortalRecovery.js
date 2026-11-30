const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const sha256 = filePath => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256');
  fs.createReadStream(filePath).on('error', reject).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
});

async function verifyManifest(manifestPath, { maximumAgeHours = 30 } = {}) {
  const resolvedManifest = path.resolve(manifestPath);
  const manifest = JSON.parse(await fs.promises.readFile(resolvedManifest, 'utf8'));
  if (manifest.schemaVersion !== 1 || !manifest.archive || !manifest.sha256 || !manifest.createdAt) throw new Error('Backup manifest is incomplete or unsupported');
  const archivePath = path.resolve(path.dirname(resolvedManifest), manifest.archive);
  const stat = await fs.promises.stat(archivePath);
  if (!stat.isFile() || stat.size < 1) throw new Error('Backup archive is empty');
  const actualHash = await sha256(archivePath);
  if (actualHash !== manifest.sha256) throw new Error('Backup archive checksum does not match its manifest');
  const ageHours = (Date.now() - new Date(manifest.createdAt).getTime()) / 3600000;
  if (!Number.isFinite(ageHours) || ageHours < -1 || ageHours > maximumAgeHours) throw new Error(`Backup is outside the ${maximumAgeHours}-hour recovery window`);
  return { manifest, archivePath, bytes: stat.size, ageHours: Math.max(0, ageHours), sha256: actualHash };
}

module.exports = { sha256, verifyManifest };
