'use strict';

const http = require('node:http');
const { main } = require('./index');

const PORT = Number(process.env.PORT || 9000);

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', async () => {
    try {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const result = await main(
        {
          httpMethod: req.method,
          path: (req.url || '/').split('?')[0],
          headers: req.headers || {},
          body: rawBody,
        },
        {}
      );
      const status = Number(result?.statusCode || 200);
      const headers = result?.headers || { 'Content-Type': 'application/json; charset=utf-8' };
      res.writeHead(status, headers);
      res.end(typeof result?.body === 'string' ? result.body : JSON.stringify(result?.body ?? ''));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || 'Server error' }));
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`sync-records HTTP server listening on :${PORT}`);
});
