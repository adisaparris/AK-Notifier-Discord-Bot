// What the dashboard's API sends and takes (PLAN.md section 8). The React
// app in dashboard/ imports these types too, so this file imports nothing:
// the server's own types are checked against these where they are built.

export type Category =
  | 'podcasts'
  | 'youtube'
  | 'shows'
  | 'anime'
  | 'twitch'
  | 'games'
  | 'manga'
  | 'movies'
  | 'sites';
export type CardSize = 'full' | 'small' | 'none';
export type ButtonKind = 'link' | 'ping' | 'more';
export type DeliveryMode = 'instant' | 'daily' | 'weekly';
export type SubscriberMode = 'ping' | 'dm' | 'silent';
export type PageWatchPolicy = 'approval' | 'everyone' | 'owner';
export type ActivityState =
  'sent' | 'digest' | 'filtered' | 'held' | 'sending' | 'failed';
/** Where a value comes from: the follow, its category, the server, or the built-in default. */
export type From = 'follow' | 'category' | 'server' | 'default';

export interface Named {
  id: string;
  name: string;
}

export interface FontRole {
  family: string;
  weight: number;
}

export interface ThemeData {
  name: string;
  kind: 'cinematic' | 'neon' | 'minimal' | 'manga';
  colors: {
    background: string;
    text: string;
    secondary: string;
    accent: string;
    glow?: string | undefined;
  };
  accentFromArt: boolean;
  fonts: { label: FontRole; title: FontRole; body: FontRole; facts: FontRole };
  corners: number;
  grain: number;
  layouts: Partial<Record<Category, 'backdrop' | 'screen' | 'cover'>>;
}

export interface ThemeSummary {
  id: string;
  name: string;
  custom: boolean;
  data: ThemeData;
  /** Follows, categories and people using it. */
  usedBy: number;
}

export interface FontFace {
  family: string;
  weight: number;
  url: string;
}

/** Everything the app needs once: lists for menus, and its own look. */
export interface Session {
  version: string;
  now: number;
  timeZone: string;
  ownerId: string;
  /** The theme the dashboard itself uses. */
  theme: ThemeData & { id: string; scheme: 'dark' | 'light' };
  fonts: FontFace[];
  categories: { id: Category; name: string }[];
  providers: { id: string; label: string; category: Category }[];
  channels: Named[];
  themes: Named[];
  templateVariables: { name: string; description: string }[];
  builtInTemplates: { name: string; text: string }[];
  /** Text lines saved in Settings. */
  savedTemplates: { name: string; text: string }[];
  cardSizes: { id: CardSize; label: string }[];
  buttons: { id: ButtonKind; label: string }[];
  delays: number[];
  fontChoices: { family: string; weights: number[] }[];
  layoutCategories: Category[];
  /** Whether Send test can reach Discord. */
  canSend: boolean;
  /** Whether cards are drawn here (not in a test without a renderer). */
  canDraw: boolean;
}

export interface UpcomingItem {
  at: number;
  name: string;
  text: string;
  url: string | null;
  provider: string;
  dateOnly: boolean;
  channels: Named[];
}

export interface AttentionItem {
  kind: 'source' | 'service' | 'failed' | 'watch' | 'spotify' | 'backup';
  text: string;
  /** A page of the dashboard: "/follows/12". */
  href?: string;
}

export interface Home {
  upcoming: UpcomingItem[];
  recent: ActivityItem[];
  attention: AttentionItem[];
}

export interface Person {
  id: string;
  name: string;
}

export interface FollowListItem {
  id: number;
  title: string;
  link: string | null;
  art: string | null;
  provider: string;
  providerLabel: string;
  category: Category;
  channel: Named;
  people: (Person & { mode: SubscriberMode })[];
  createdBy: Person;
  pausedUntil: number | null;
  deliveryMode: DeliveryMode;
  theme: Named | null;
  healthy: boolean;
  lastError: string | null;
}

export interface Layer<T> {
  value: T;
  from: From;
}

export interface FilterSpec {
  toggles: { key: string; label: string; description?: string }[];
  choices: (
    | {
        key: string;
        label: string;
        options: { value: string; label: string }[];
      }
    | { key: string; label: string; dropTime: true }
  )[];
  sets: {
    key: string;
    label: string;
    none: string;
    options: { value: string; label: string }[];
  }[];
  forms: {
    key: string;
    button: string;
    title: string;
    fields: {
      key: string;
      label: string;
      description?: string;
      placeholder?: string;
      paragraph?: true;
      maxLength: number;
      required?: true;
    }[];
    values: Record<string, string>;
  }[];
  /** Include and exclude words. */
  words: boolean;
  minLength: boolean;
}

/** A follow's settings: null means "inherited". */
export interface FollowSettings {
  channelId: string;
  theme: string | null;
  cardSize: CardSize | null;
  accent: string | null;
  textTemplate: string | null;
  buttons: ButtonKind[] | null;
  deliveryMode: DeliveryMode;
  delayMinutes: number;
  filters: Record<string, unknown>;
}

export interface FollowDetail {
  item: FollowListItem;
  settings: FollowSettings;
  /** What each setting is when the follow has none of its own. */
  inherited: {
    theme: Layer<Named>;
    cardSize: Layer<CardSize>;
    buttons: Layer<ButtonKind[]>;
    template: Layer<string | null>;
  };
  filterSpec: FilterSpec;
  /** Something to preview: its latest release. */
  latest: { title: string; at: number } | null;
}

/** Changes from the editor. Only what is given changes. */
export interface FollowDraft {
  channelId?: string;
  theme?: string | null;
  cardSize?: CardSize | null;
  accent?: string | null;
  textTemplate?: string | null;
  buttons?: ButtonKind[] | null;
  deliveryMode?: DeliveryMode;
  delayMinutes?: number;
  filters?: Record<string, unknown>;
  /** A filter form's fields, by form key. */
  forms?: Record<string, Record<string, string>>;
}

export interface Problem {
  /** The setting it is about, such as "textTemplate". */
  field?: string;
  message: string;
}

export interface CardImage {
  url: string;
  alt: string;
  width: number;
  height: number;
}

/** A Discord message as it will look. */
export interface MessagePreview {
  content: string;
  card: CardImage | null;
  linkButton: { label: string; url: string } | null;
  actions: string[];
  /** The release it shows. */
  release: { title: string; at: number };
}

export interface BulkChange {
  ids: number[];
  action: 'channel' | 'theme' | 'delivery' | 'pause' | 'resume' | 'remove';
  value?: string | null;
}

export interface ActivityItem {
  id: number;
  at: number;
  state: ActivityState;
  stateLabel: string;
  reason: string;
  kind: string;
  destination: string;
  /** "#alerts" or "DM to Sam". */
  where: string;
  title: string | null;
  source: string | null;
  provider: string | null;
  followId: number | null;
  url: string | null;
  content: string | null;
  card: string | null;
  canResend: boolean;
}

export interface ActivityPage {
  items: ActivityItem[];
  /** Pass as `before` for older entries. */
  next: number | null;
}

export interface ServiceStatus {
  id: string;
  label: string;
  state: 'ok' | 'failing' | 'down' | 'off';
  detail: string;
  sources: number;
  unhealthy: number;
}

/** Requests to one service today (UTC), and its daily allowance if it has one. */
export interface Usage {
  service: string;
  used: number;
  limit: number | null;
  unit: string;
}

/** MetaForge, which Rob Run reads (PLAN-ROBRUN.md section 6). */
export interface MetaForgeStatus {
  name: string;
  link: string;
  keySet: boolean;
  /** When a request last worked; null: not yet. */
  lastSuccessAt: number | null;
  requestsToday: number;
  /** The bot's own cap, under MetaForge's 20 a minute without a key. */
  perMinute: number;
  /** After MetaForge asked us to slow down: no request until then. */
  waitingUntil: number | null;
}

export interface Connections {
  services: ServiceStatus[];
  /** Null when Rob Run isn't built in (the demo without it). */
  metaforge: MetaForgeStatus | null;
  spotify: {
    configured: boolean;
    connected: boolean;
    account: string | null;
    reconnectBy: number | null;
    connectUrl: string;
  };
  usage: Usage[];
  deliveriesToday: Record<string, number>;
  startedAt: number;
}

export interface PersonSettings extends Person {
  follows: number;
  timeZone: string | null;
  quietHours: string;
  dmTheme: Named | null;
  followLimit: number | null;
}

export interface ServerSettings {
  defaultTheme: string;
  /** Null: the server default. */
  dashboardTheme: string | null;
  soundEffects: boolean;
  template: string | null;
  cardSize: CardSize;
  buttons: ButtonKind[];
  categories: Record<
    Category,
    {
      channelId: string | null;
      theme: string | null;
      template: string | null;
      cardSize: CardSize | null;
    }
  >;
  digest: { daily: string; weeklyDay: number; weekly: string };
  dropTime: string;
  followLimit: number;
  pageWatches: PageWatchPolicy;
  people: PersonSettings[];
  templates: { name: string; text: string }[];
}

export type SettingsChange = Partial<
  Omit<ServerSettings, 'people' | 'templates' | 'categories' | 'digest'>
> & {
  categories?: Partial<
    Record<
      Category,
      Partial<{
        channelId: string | null;
        theme: string | null;
        template: string | null;
        cardSize: CardSize | null;
      }>
    >
  >;
  digest?: Partial<ServerSettings['digest']>;
};

export interface SavedPodcast {
  id: string;
  title: string;
  subtitle: string | null;
  art: string | null;
  followed: boolean;
}

export interface BackupFileInfo {
  /** "ak-notifier-2026-12-17.sqlite" */
  name: string;
  /** The server-time date it was made on, YYYY-MM-DD. */
  date: string;
  bytes: number;
  /** When it was written. */
  at: number;
}

export interface Backups {
  /** When the nightly backup runs: "3:30 AM". */
  time: string;
  timeZone: string;
  /** How many are kept. */
  keep: number;
  /** The last nightly (or Back up now) attempt. */
  last: { at: number; ok: boolean; name?: string; error?: string } | null;
  /** Newest first. */
  files: BackupFileInfo[];
}

export interface ReportLine {
  title: string;
  /** "#channel" or "DM to Name", when it was for one place. */
  where: string | null;
  why: string;
  at: number;
  /** A dashboard page about it. */
  href: string | null;
}

/** The last days on Activity: whether anything was missed or posted twice. */
export interface RunReport {
  days: number;
  since: number;
  /** Nothing missed and nothing repeated. */
  ok: boolean;
  counts: {
    sent: number;
    digests: number;
    filtered: number;
    held: number;
    failed: number;
  };
  repeats: (ReportLine & { times: number })[];
  missed: ReportLine[];
  /** How often the bot started in the window, and its longest gap. */
  starts: number;
  longestGap: { minutes: number; at: number } | null;
}

// ---- Rob Run (PLAN-ROBRUN.md section 6) -----------------------------------------

/** One person's Rob Run settings, as /robrun alerts saves them. */
export interface RobRunProfile {
  on: boolean;
  open: boolean;
  soon: boolean;
  /** Minutes before the wipe. */
  reminders: number[];
  wiped: boolean;
  maintenance: boolean;
  types: string[];
  regions: string[];
  every: boolean;
  limitMinutes: number;
  dm: boolean;
}

export interface RobRunServer {
  followId: number;
  /** "US 6330 Nuevo Cerro" */
  title: string;
  /** "Fresh Fish" */
  type: string;
  startTs: number;
  wipeAt: number;
  /** "6 days 23 hours" */
  left: string;
  people: string[];
  /** The owner follows it, so the owner can stop following it here. */
  mine: boolean;
}

export interface RobRunOpenings {
  /** "US Fresh Fish" */
  label: string;
  /** When the bot last saved what MetaForge said. */
  at: number;
  nextScheduledAt: number | null;
  unavailable: boolean;
  newest: { label: string; name: string; startTs: number; daily: boolean }[];
}

export interface RobRunPage {
  profile: RobRunProfile;
  channel: Named | null;
  /** True when no channel was picked and Rob Run uses the games channel. */
  channelIsGames: boolean;
  types: Named[];
  regions: Named[];
  reminders: { minutes: number; label: string }[];
  limits: { minutes: number; label: string }[];
  /** How many people have Rob Run alerts on. */
  peopleOn: number;
  maintenance: { active: boolean; since: number | null } | null;
  servers: RobRunServer[];
  openings: RobRunOpenings[];
  metaforge: { name: string; link: string };
}
