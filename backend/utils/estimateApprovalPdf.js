const {
  addPageFooters,
  createDocument,
  drawBrandHeader,
  drawDetailsGrid,
  drawMetadataColumns,
  drawNotePanel,
  drawSectionTitle,
  drawText
} = require('./pdfDesign');

const money = value => Number(value || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const formatDate = value => value ? new Date(value).toLocaleString('en-US', { timeZone: 'America/Phoenix', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Not recorded';

function createEstimateApprovalPdf(quote, decision) {
  return new Promise((resolve, reject) => {
    const document = createDocument({ title: `Approval ${quote.quoteReference}`, subject: 'Customer estimate approval confirmation' });
    const chunks = [];
    document.on('data', chunk => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    drawBrandHeader(document, { documentType: 'Approval confirmation', reference: quote.quoteReference, status: 'Approved', meta: [`Revision ${quote.revisionNumber}`, formatDate(decision.decisionAt)] });
    drawMetadataColumns(document, [
      { label: 'Approved by', value: decision.typedName, lines: [quote.customerSnapshot?.email] },
      { label: 'Service', value: quote.jobSnapshot?.service || 'Home service', lines: [quote.jobSnapshot?.requestReference || quote.jobSnapshot?.orderReference] },
      { label: 'Approved total', value: money(quote.customerTotal), lines: [`Valid through ${formatDate(quote.validUntil)}`] }
    ]);
    drawDetailsGrid(document, [
      { label: 'Decision', value: 'Approved' }, { label: 'Approval source', value: 'Residential client portal' },
      { label: 'Estimate revision', value: String(decision.revisionNumber || quote.revisionNumber) }, { label: 'Terms accepted', value: decision.termsAccepted ? 'Yes' : 'No' }
    ]);
    drawSectionTitle(document, 'Approved scope');
    drawText(document, quote.scopeOfWork || 'Service scope as shown in the approved estimate.');
    drawNotePanel(document, { label: 'Approval record', value: `${decision.typedName} approved estimate ${quote.quoteReference}, revision ${quote.revisionNumber}, on ${formatDate(decision.decisionAt)}. Approval does not itself confirm a service date.` });
    drawNotePanel(document, { label: 'Record integrity', value: `Terms hash: ${decision.termsHash}\nEstimate snapshot hash: ${decision.quoteSnapshotHash}` });
    addPageFooters(document, { reference: quote.quoteReference });
    document.end();
  });
}

module.exports = { createEstimateApprovalPdf };
