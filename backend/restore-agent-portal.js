require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const { spawn } = require('child_process');
const path = require('path');
const { verifyManifest } = require('./utils/agentPortalRecovery');

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function main() {
  const manifestPath = process.argv.find(value => value.endsWith('.json')) || process.env.AGENT_BACKUP_MANIFEST;
  if (!manifestPath) throw new Error('A backup manifest path is required');
  const verified = await verifyManifest(path.resolve(manifestPath), { maximumAgeHours: Number(process.env.AGENT_BACKUP_MAX_AGE_HOURS || 720) });
  if (!process.argv.includes('--apply')) { process.stdout.write(`Restore preflight passed for ${verified.archivePath}. Re-run with --apply in an isolated recovery environment.\n`); return; }
  if (process.env.CONFIRM_AGENT_PORTAL_RESTORE !== 'RESTORE') throw new Error('Set CONFIRM_AGENT_PORTAL_RESTORE=RESTORE before applying a restore');
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await run(process.env.MONGORESTORE_BIN || 'mongorestore', [`--uri=${process.env.MONGODB_URI}`, `--archive=${verified.archivePath}`, '--gzip', '--drop', '--stopOnError']);
  process.stdout.write('Restore completed. Run application smoke tests before directing traffic to this database.\n');
}

if (require.main === module) main().catch(error => { console.error(`Restore failed: ${error.message}`); process.exitCode = 1; });
module.exports = { main, run };
