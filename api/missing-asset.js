// The answer for a file under /assets, /cards or /sounds that is not there
// (the last rewrite in vercel.json; a file that exists is served before any
// rewrite). The cache rules for those folders match the address whatever the
// status, so the host's own 404 was kept for as long as the file would have
// been, a year for a hashed one. A function's Cache-Control beats the rule's.

export default function handler(_req, res) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).send('Not found.\n');
}
