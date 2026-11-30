require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sha256 } = require('./utils/agentPortalRecovery');

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  const outputDir = path.resolve(process.env.AGENT_BACKUP_DIR || path.join(__dirname, 'backups'));
  await fs.promises.mkdir(outputDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archiveName = `agent-portal-${stamp}.archive.gz`; const archivePath = path.join(outputDir, archiveName);
  await run(process.env.MONGODUMP_BIN || 'mongodump', [`--uri=${uri}`, `--archive=${archivePath}`, '--gzip']);
  const stat = await fs.promises.stat(archivePath); const digest = await sha256(archivePath);
  const manifest = { schemaVersion: 1, createdAt: new Date().toISOString(), archive: archiveName, bytes: stat.size, sha256: digest, format: 'mongodb-archive-gzip', recoveryTarget: 'complete-database' };
  const manifestPath = `${archivePath}.manifest.json`; await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`Backup complete: ${manifestPath}\n`);
}

if (require.main === module) main().catch(error => { console.error(`Backup failed: ${error.message}`); process.exitCode = 1; });
module.exports = { main, run };
