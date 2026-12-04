/** Write a printable, text-only PDF without a browser or a paid API. */
export function reportPdf(name, data) {
  const encoder = new TextEncoder();
  const safe = value => String(value ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, ' ').replace(/[()\\]/g, '\\$&');
  const iso = value => value || 'Unknown';
  const reports = [...new Map([...data.emergencies.map(item => item.reports[0]), ...data.items.slice(0, 50)].map(item => [item.id, item])).values()];
  const paragraphs = [
    'INTEL FUSION', name, data.since + ' through ' + data.through + ' (UTC)',
    data.unique_reports + ' unique reports | ' + data.updates + ' updates | ' + data.emergencies.length + ' emergency alerts',
    ...(data.first_collection ? [] : ['Collection history has not started.']),
  ];
  for (const item of reports) paragraphs.push('', item.title,
    item.publisher + ' | ' + item.status + ' | ' + item.confidence + ' confidence',
    'Published ' + iso(item.published_at) + ' | Collected ' + iso(item.collected_at), item.description, item.action, item.url);
  const lines = paragraphs.flatMap(value => String(value ?? '').match(/.{1,94}(?:\s|$)|.{1,94}/g) || ['']);
  const objects = ['', '<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const pages = [];
  for (let offset = 0; offset < lines.length; offset += 50) {
    const page = objects.length;
    const stream = ['BT', '/F1 10 Tf', '13 TL', '45 755 Td',
      ...lines.slice(offset, offset + 50).map(line => '(' + safe(line) + ') Tj T*'), 'ET'].join('\n');
    pages.push(page + ' 0 R');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (page + 1) + ' 0 R >>');
    objects.push('<< /Length ' + encoder.encode(stream).length + ' >>\nstream\n' + stream + '\nendstream');
  }
  objects[2] = '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.join(' ') + '] >>';
  let document = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f \n'];
  for (let index = 1; index < objects.length; index++) {
    offsets.push(String(encoder.encode(document).length).padStart(10, '0') + ' 00000 n \n');
    document += index + ' 0 obj\n' + objects[index] + '\nendobj\n';
  }
  const xref = encoder.encode(document).length;
  return document + 'xref\n0 ' + objects.length + '\n' + offsets.join('') +
    'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
}
