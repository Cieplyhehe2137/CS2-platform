import { gzipSync } from 'node:zlib';
import type { RequestHandler } from 'express';

const MIN_LENGTH = 1024;

/** Pakuje większe odpowiedzi JSON. Turniej z 480 meczami to 250 KB zwykłego tekstu, a 10 KB po spakowaniu. */
export const compressJson: RequestHandler = (req, res, next) => {
  const plain = res.json.bind(res);
  res.json = (body: unknown) => {
    const text = JSON.stringify(body);
    res.vary('Accept-Encoding');
    if (text === undefined || text.length < MIN_LENGTH || !req.acceptsEncodings('gzip')) return plain(body);
    return res.set('Content-Encoding', 'gzip').type('json').send(gzipSync(text));
  };
  next();
};
