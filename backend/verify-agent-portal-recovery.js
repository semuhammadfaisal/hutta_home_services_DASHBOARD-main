const path = require('path');
const { verifyManifest } = require('./utils/agentPortalRecovery');

async function main() {
  const manifestPath = process.argv[2] || process.env.AGENT_BACKUP_MANIFEST;
  if (!manifestPath) throw new Error('Pass a backup manifest path or set AGENT_BACKUP_MANIFEST');
  const result = await verifyManifest(path.resolve(manifestPath), { maximumAgeHours: Number(process.env.AGENT_BACKUP_MAX_AGE_HOURS || 30) });
  process.stdout.write(`Recovery verification passed: ${result.bytes} bytes, SHA-256 ${result.sha256}\n`);
}

if (require.main === module) main().catch(error => { console.error(`Recovery verification failed: ${error.message}`); process.exitCode = 1; });
module.exports = { main };
