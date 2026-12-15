// YouTube's channel feed (www.youtube.com/feeds/videos.xml?channel_id=...):
// an Atom feed of the latest 15 uploads. The backup when the Data API is down
// or out of quota. It has no lengths and no live status, but a Short's link
// goes to /shorts/.

export interface FeedEntry {
  videoId: string;
  title: string;
  link: string;
  published: number;
  thumbnail?: string;
  short: boolean;
}

export interface Feed {
  title?: string;
  entries: FeedEntry[];
}

export function parseFeed(xml: string): Feed {
  if (!/<feed[\s>]/.test(xml))
    throw new Error('The YouTube feed is not an Atom feed.');
  const head = xml.split('<entry>')[0] ?? '';
  const title = text(head, 'title');
  const entries: FeedEntry[] = [];
  for (const [, body = ''] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const videoId = text(body, 'yt:videoId');
    const published = Date.parse(text(body, 'published') ?? '');
    if (!videoId || Number.isNaN(published)) continue;
    const link =
      /<link[^>]*rel="alternate"[^>]*href="([^"]+)"/.exec(body)?.[1] ??
      `https://www.youtube.com/watch?v=${videoId}`;
    const thumbnail = /<media:thumbnail[^>]*url="([^"]+)"/.exec(body)?.[1];
    entries.push({
      videoId,
      title: text(body, 'title') ?? videoId,
      link: decode(link),
      published,
      short: /\/shorts\//.test(link),
      ...(thumbnail ? { thumbnail: decode(thumbnail) } : {}),
    });
  }
  return { ...(title ? { title } : {}), entries };
}

function text(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(
    xml,
  );
  return match?.[1] === undefined ? undefined : decode(match[1].trim());
}

function decode(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
