function manualResult() {
  return {
    provider: 'manual',
    providerVersion: '1',
    status: 'not_configured',
    items: [],
    message: 'Automated extraction is not configured. Review the original document and enter scope manually.'
  };
}

async function parseInspectionDocument({ buffer, mimeType, filename }, provider = process.env.INSPECTION_PARSER_PROVIDER || 'manual') {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw Object.assign(new Error('Inspection document content is required'), { status: 400 });
  if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) throw Object.assign(new Error('Unsupported inspection document type'), { status: 400 });
  if (provider === 'manual') return manualResult();
  if (provider === 'generic_json') {
    const url = process.env.INSPECTION_PARSER_URL; const token = process.env.INSPECTION_PARSER_TOKEN;
    if (!url || !token) throw Object.assign(new Error('Inspection parser URL or credential is not configured'), { status: 503, code: 'PARSER_NOT_CONFIGURED' });
    const form = new FormData(); form.append('document', new Blob([buffer], { type: mimeType }), filename || 'inspection-document');
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: form, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Object.assign(new Error(`Inspection parser returned ${response.status}`), { status: 502 });
    const payload = await response.json(); const rawItems = Array.isArray(payload?.items) ? payload.items : [];
    const items = rawItems.slice(0, 100).map(item => ({ category: String(item.category || '').trim().slice(0, 120), summary: String(item.summary || '').trim().slice(0, 1000), confidence: Number.isFinite(Number(item.confidence)) ? Math.max(0, Math.min(1, Number(item.confidence))) : undefined })).filter(item => item.summary);
    return { provider, providerVersion: String(payload?.providerVersion || 'unknown').slice(0, 80), status: 'draft', items, message: 'Automated findings require human review.' };
  }
  // Provider implementations must return drafts only; callers retain the
  // original file and require explicit human review.
  throw Object.assign(new Error(`Inspection parser provider '${provider}' is not configured`), { status: 503, code: 'PARSER_NOT_CONFIGURED', exposeDetails: { filename } });
}

module.exports = { manualResult, parseInspectionDocument };
