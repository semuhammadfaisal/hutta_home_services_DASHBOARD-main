const mongoose = require('mongoose');
require('dotenv').config();
mongoose.set('autoIndex', false);

const apply = process.argv.includes('--apply');

const INDEXES = [
  {
    collection: 'orders',
    name: 'workflow_center_workspace_updated',
    key: { source: 1, workflowStatus: 1, updatedAt: -1 }
  },
  {
    collection: 'emailoutboxes',
    name: 'workflow_center_failed_email_order',
    key: { status: 1, orderId: 1 }
  }
];

const sameKey = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function inspectIndex(definition) {
  const collection = mongoose.connection.collection(definition.collection);
  const indexes = await collection.indexes();
  const existing = indexes.find(index => sameKey(index.key, definition.key));
  return {
    ...definition,
    status: existing ? 'present' : 'missing',
    existingName: existing?.name || null
  };
}

async function run() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI);
  const plan = await Promise.all(INDEXES.map(inspectIndex));
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', indexes: plan }, null, 2));
  if (!apply) return;

  for (const definition of plan.filter(index => index.status === 'missing')) {
    await mongoose.connection.collection(definition.collection).createIndex(definition.key, {
      name: definition.name,
      background: true
    });
  }
  console.log(JSON.stringify({ applied: true, created: plan.filter(index => index.status === 'missing').map(index => index.name) }, null, 2));
}

run()
  .catch(error => {
    console.error(`Workflow Center performance migration failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => mongoose.disconnect());
