import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { env } = await import('@/config/env');
const { downloadTtnPdf, pdfUrlTemplateFor } = await import('@/modules/orders/ttn-pdf.service');

// Сервер ведёт себя как SalesDrive: на строгий Accept без */* - 406, иначе PDF
let base = '';
let first = 'pdf';
let second = 'pdf';
const seen: Array<{ method?: string; url?: string; headers: IncomingHttpHeaders }> = [];
const server = createServer((req, res) => {
  seen.push({ method: req.method, url: req.url, headers: req.headers });
  if (!String(req.headers.accept ?? '').includes('*/*')) {
    res.writeHead(406, { 'Content-Type': 'text/html' }).end('Not Acceptable');
    return;
  }
  const answer = req.url?.includes('/2/?') ? first : second;
  if (answer === '404') return res.writeHead(404).end();
  if (answer === 'login') {
    return res
      .writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' })
      .end('<form><input type="password" value="PRIVATE_TOKEN"></form>');
  }
  if (answer === 'html') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>error</html>');
  if (answer === 'empty') return res.writeHead(200, { 'Content-Type': 'application/pdf' }).end();
  if (answer === 'broken') return res.writeHead(200, { 'Content-Type': 'application/pdf' }).end('not a PDF');
  if (answer === 'redirect') return res.writeHead(302, { Location: 'https://other.invalid/' }).end();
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

describe('Резервный адрес Новой почты', () => {
  const saved = {
    SALESDRIVE_URL: env.SALESDRIVE_URL,
    SALESDRIVE_TTN_PDF_URL: env.SALESDRIVE_TTN_PDF_URL,
    SALESDRIVE_TTN_PDF_SEND_API_KEY: env.SALESDRIVE_TTN_PDF_SEND_API_KEY
  };
  const ttn = '20450000000001';
  const template = '{base}/nova-poshta/print-marking/{ttn}/1/?formId=1';
  const paths = [2, 1].map(i => `/nova-poshta/print-marking/${ttn}/${i}/?formId=1`);
  beforeEach(() => {
    seen.length = 0;
    first = 'pdf';
    second = 'pdf';
    env.SALESDRIVE_URL = base + '/';
    env.SALESDRIVE_TTN_PDF_URL = '{base}/{delivery_code}/print-marking/{ttn}/1/?formId=1';
    env.SALESDRIVE_TTN_PDF_SEND_API_KEY = true;
  });
  afterEach(() => {
    Object.assign(env, saved);
    vi.unstubAllGlobals();
    first = second = 'pdf';
  });

  it('если /2/ отдаёт PDF, /1/ не вызывается', async () => {
    await downloadTtnPdf(ttn, template);
    expect(seen.map(r => r.url)).toEqual([paths[0]]);
  });

  it.each(['404', 'html', 'empty', 'broken', 'redirect'])('первый ответ %s, второй даёт PDF', async kind => {
    first = kind;
    const resolved = pdfUrlTemplateFor({ deliveryProvider: 'novaposhta', deliveryMethod: null });
    expect(resolved).toBe(template);
    const pdf = await downloadTtnPdf(ttn, resolved!);
    expect(pdf.toString()).toBe('%PDF-1.4 test');
    expect(seen.map(r => r.url)).toEqual(paths);
    expect(seen.every(r => r.headers['x-api-key'] === env.SALESDRIVE_API_KEY)).toBe(true);
  });

  it.each(['/1?', '/2?', '/2/?'])('шаблон с %s при HTML проверяет /2/, затем /1/', async variant => {
    first = 'html';
    await downloadTtnPdf(ttn, template.replace('/1/?', variant));
    expect(seen.map(r => r.url)).toEqual(paths);
  });

  it('отмечает форму входа и отправку ключа, не показывает содержимое HTML и сам ключ', async () => {
    first = second = 'login';
    const error = await downloadTtnPdf(ttn, template).catch(e => e.message);
    expect(error).toContain('HTML с полем пароля');
    expect(error).toContain('X-Api-Key отправлен');
    expect(error).not.toContain('PRIVATE_TOKEN');
    expect(error).not.toContain(env.SALESDRIVE_API_KEY);
    expect(seen.map(r => r.url)).toEqual(paths);
  });

  it('иная ссылка не вызывает второй запрос и объясняет, что проверен один адрес', async () => {
    first = second = 'html';
    env.SALESDRIVE_TTN_PDF_SEND_API_KEY = false;
    await expect(downloadTtnPdf(ttn, '{base}/other/{ttn}')).rejects.toThrow(/X-Api-Key не отправлен.*одна ссылка/);
    expect(seen).toHaveLength(1);
  });

  it('после таймаута второй запрос получает отдельный таймер', async () => {
    const get = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response('%PDF-1.4'));
    vi.stubGlobal('fetch', get);
    await downloadTtnPdf(ttn, template);
    expect(get.mock.calls.map(([url]) => url)).toEqual(paths.map(path => base + path));
    expect(get.mock.calls[1][1]?.signal).not.toBe(get.mock.calls[0][1]?.signal);
  });

  it('обе ошибки видны, третьего запроса нет', async () => {
    first = '404';
    second = 'html';
    await expect(downloadTtnPdf(ttn, template)).rejects.toThrow(/[/]2[/].*HTTP 404.*[/]1[/].*не PDF/);
    expect(seen.map(r => r.url)).toEqual(paths);
  });

  it.each([
    '{base}/ukrposhta/print-marking/{ttn}/1/?formId=1',
    '{base}/nova-poshta/print-marking/{ttn}/3/?formId=1',
    '{base}/custom/{ttn}/1/?formId=1',
    '{base}/nova-poshta/print-marking/{ttn}/1/?formId=7'
  ])('другой адрес не меняется — %s', async url => {
    first = second = '404';
    await expect(downloadTtnPdf(ttn, url)).rejects.toThrow('HTTP 404');
    expect(seen).toHaveLength(1);
  });

  it('совпадающий путь на другом сервере не получает ключ и второй запрос', async () => {
    first = second = '404';
    env.SALESDRIVE_URL = 'http://127.0.0.1:1';
    await expect(downloadTtnPdf(ttn, template.replace('{base}', base))).rejects.toThrow('HTTP 404');
    expect(seen.map(r => r.url)).toEqual([paths[1]]);
    expect(seen[0].headers['x-api-key']).toBeUndefined();
  });
});
