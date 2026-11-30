const PORTAL_SOURCES = ['residential_portal', 'agent_fulfillment', 'commercial_portal'];
const ISOLATED_INTAKE_SOURCES = ['agent_portal'];
const REQUEST_INBOX_SOURCES = [...PORTAL_SOURCES, 'website'];
function workspaceFilter(req) {
  const workspace = String(req.query?.workspace || '').toLowerCase();
  if (workspace === 'service-requests') {
    return { $and: [
      { source: { $in: REQUEST_INBOX_SOURCES } },
      { workflowStatus: 'request_received' }
    ] };
  }
  return {
    $and: [
      { source: { $nin: ISOLATED_INTAKE_SOURCES } },
      { $or: [
        { source: { $nin: REQUEST_INBOX_SOURCES } },
        { workflowStatus: { $ne: 'request_received' } }
      ] }
    ]
  };
}
module.exports = { PORTAL_SOURCES, ISOLATED_INTAKE_SOURCES, REQUEST_INBOX_SOURCES, workspaceFilter };
