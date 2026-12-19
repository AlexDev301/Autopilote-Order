import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { downloadTtnPdf } = await import('@/modules/orders/ttn-pdf.service');

// Сервер ведёт себя как SalesDrive: на строгий Accept без */* - 406, иначе PDF
let base = '';
const seen: Array<{ method?: string; url?: string; headers: IncomingHttpHeaders }> = [];
const server = createServer((req, res) => {
  seen.push({ method: req.method, url: req.url, headers: req.headers });
  if (!String(req.headers.accept ?? '').includes('*/*')) {
    res.writeHead(406, { 'Content-Type': 'text/html' }).end('Not Acceptable');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('%PDF-1.4 test');
});

beforeAll(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));

describe('Скачивание PDF ТТН', () => {
  it('GET с Accept как у браузера - сервер, который не отдаёт на строгий application/pdf, отдаёт PDF', async () => {
    const buf = await downloadTtnPdf('20450000000001', `${base}/nova-poshta/print-marking/{ttn}/1/?formId=1`);
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const r = seen.at(-1)!;
    expect(r.method).toBe('GET');
    expect(r.url).toBe('/nova-poshta/print-marking/20450000000001/1/?formId=1');
    expect(r.headers.accept).toContain('application/pdf');
    expect(r.headers['user-agent']).toContain('AutoOrder');
    // Ключ API на чужой адрес не уходит
    expect(r.headers['x-api-key']).toBeUndefined();
  });
});
