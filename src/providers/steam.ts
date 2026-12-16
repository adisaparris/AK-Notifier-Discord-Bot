// Steam links, shared by game deals and patch notes.

/**
 * The app ID in a Steam store or community link, or "app/123". Undefined for
 * anything else, plain numbers included (a game named "1993" is a name).
 */
export function steamAppId(input: string): number | undefined {
  const text = input.trim();
  const match =
    /^(?:https?:\/\/)?(?:store\.steampowered\.com|steamcommunity\.com)\/(?:app|games|news\/app)\/(\d{1,10})/i.exec(
      text,
    ) ?? /^app\/(\d{1,10})$/i.exec(text);
  const id = Number(match?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** The game's name from a store link's slug: ".../app/892970/Valheim/" gives "Valheim". */
export function steamSlugName(input: string): string | undefined {
  const slug = /store\.steampowered\.com\/app\/\d+\/([^/?#]+)/i.exec(
    input,
  )?.[1];
  if (!slug) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(slug);
  } catch {
    return undefined;
  }
  return name.replace(/_/g, ' ').trim() || undefined;
}

export function steamStoreLink(appid: number): string {
  return `https://store.steampowered.com/app/${appid}/`;
}
