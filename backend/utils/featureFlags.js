function enabled(name, { productionDefault = false, nonProductionDefault = true } = {}) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return process.env.NODE_ENV === 'production' ? productionDefault : nonProductionDefault;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

function agentPortalEnabled() {
  return enabled('AGENT_PORTAL_ENABLED', { productionDefault: false, nonProductionDefault: true });
}

function agentPilotAllows(user) {
  const configured = String(process.env.AGENT_PORTAL_PILOT_EMAILS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  if (!configured.length) return true;
  return configured.includes(String(user?.email || '').trim().toLowerCase());
}

module.exports = { agentPilotAllows, agentPortalEnabled, enabled };
