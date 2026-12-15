// The buttons under alerts and in menus carry a custom ID saying what to do
// and to which follow: "ak:<action>:<follow id>". Kept short: Discord allows
// 100 characters.

export type FollowAction =
  | 'ping' // "Ping me for this": add or remove the person who pressed it
  | 'more' // "More": the private menu
  | 'pause' // pause for a week, or resume
  | 'edit' // open the settings
  | 'unfollow'; // remove me; the follow stops posting once nobody is left

export function actionId(action: FollowAction, followId: number): string {
  return `ak:${action}:${followId}`;
}

export function parseActionId(
  id: string,
): { action: FollowAction; followId: number } | undefined {
  const match = /^ak:(ping|more|pause|edit|unfollow):(\d{1,12})$/.exec(id);
  if (!match?.[1] || !match[2]) return undefined;
  return { action: match[1] as FollowAction, followId: Number(match[2]) };
}
