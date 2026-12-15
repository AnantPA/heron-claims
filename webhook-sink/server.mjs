// Test tooling only: a tiny HTTP server that accepts webhook deliveries and shows the last 100.
// Not part of the product. POST anything to /hooks (or /hooks/fail to get a 500 back);
// open http://localhost:8090/ to see what arrived.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const received = [];

const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/hooks')) {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let parsed = body;
      try {
        parsed = JSON.parse(body);
      } catch {}
      received.unshift({
        receivedAt: new Date().toISOString(),
        path: req.url,
        signature: req.headers['heron-signature'] ?? null,
        bodySha256: createHash('sha256').update(body).digest('hex'),
        body: parsed,
      });
      received.length = Math.min(received.length, 100);
      console.log(`${new Date().toISOString()} ${req.url} ${parsed?.type ?? ''} ${parsed?.data?.claim?.reference ?? ''}`);
      const fail = req.url.startsWith('/hooks/fail');
      res.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: !fail }));
    });
    return;
  }
  if (req.method === 'GET' && (req.url === '/' || req.url === '/deliveries')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ count: received.length, deliveries: received }, null, 2));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(8090, () => console.log('webhook-sink listening on :8090'));
