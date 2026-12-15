// One plain page for the web server's few answers, in the bot's colours.
// Everything shown is escaped.

export interface PageBody {
  title: string;
  lines: string[];
  link?: { href: string; label: string };
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function page(body: PageBody, version: string): string {
  const lines = body.lines
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('\n    ');
  const link = body.link
    ? `<p><a class="button" href="${escapeHtml(body.link.href)}">${escapeHtml(body.link.label)}</a></p>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(body.title)} · AK Notifier</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #0b0b0e; color: #f4f1ea; font: 17px/1.5 system-ui, sans-serif; }
    main { max-width: 34rem; padding: 2rem 1.5rem; }
    h1 { font-size: 1.6rem; margin: 0 0 1rem; }
    h1::before { content: ""; display: inline-block; width: .6em; height: .6em;
      margin-right: .5em; border-radius: 50%; background: #ffb65c; }
    p { margin: 0 0 1rem; color: #c9c6be; }
    .button { display: inline-block; padding: .7rem 1.2rem; border-radius: 8px;
      background: #ffb65c; color: #0b0b0e; font-weight: 600; text-decoration: none; }
    .button:focus-visible { outline: 3px solid #f4f1ea; outline-offset: 3px; }
    footer { margin-top: 2rem; font-size: .85rem; color: #8a877f; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(body.title)}</h1>
    ${lines}
    ${link}
    <footer>AK Notifier ${escapeHtml(version)}</footer>
  </main>
</body>
</html>
`;
}
