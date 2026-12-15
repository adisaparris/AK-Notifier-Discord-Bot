// Schema changes, applied in order. Never edit a migration that has shipped:
// add a new one. PRAGMA user_version records how many have run.
//
// Every time is UTC milliseconds since 1970. The unique keys are what stop
// duplicates (PLAN.md section 4).

export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE sources (
    id               INTEGER PRIMARY KEY,
    provider         TEXT    NOT NULL,
    external_id      TEXT    NOT NULL,
    title            TEXT    NOT NULL,
    link             TEXT,
    art_url          TEXT,
    check_state      TEXT,                         -- JSON owned by the provider
    seeded_at        INTEGER,                      -- first successful check; NULL before it
    next_check_at    INTEGER NOT NULL DEFAULT 0,
    last_checked_at  INTEGER,
    last_success_at  INTEGER,
    failure_count    INTEGER NOT NULL DEFAULT 0,   -- failures in a row
    healthy          INTEGER NOT NULL DEFAULT 1,
    last_error       TEXT,
    created_at       INTEGER NOT NULL,
    UNIQUE (provider, external_id)
  );

  CREATE TABLE follows (
    id             INTEGER PRIMARY KEY,
    source_id      INTEGER NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
    channel_id     TEXT    NOT NULL,
    created_by     TEXT    NOT NULL,
    theme          TEXT,
    filters        TEXT    NOT NULL DEFAULT '{}',
    delay_minutes  INTEGER NOT NULL DEFAULT 0,
    delivery_mode  TEXT    NOT NULL DEFAULT 'instant'
                   CHECK (delivery_mode IN ('instant', 'daily', 'weekly')),
    text_template  TEXT,
    paused_until   INTEGER,
    created_at     INTEGER NOT NULL,
    UNIQUE (source_id, channel_id)
  );

  CREATE TABLE subscribers (
    id          INTEGER PRIMARY KEY,
    follow_id   INTEGER NOT NULL REFERENCES follows (id) ON DELETE CASCADE,
    user_id     TEXT    NOT NULL,
    mode        TEXT    NOT NULL DEFAULT 'ping' CHECK (mode IN ('ping', 'dm', 'silent')),
    created_at  INTEGER NOT NULL,
    UNIQUE (follow_id, user_id)
  );

  CREATE TABLE events (
    id            INTEGER PRIMARY KEY,
    source_id     INTEGER NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
    kind          TEXT    NOT NULL,
    external_id   TEXT    NOT NULL,
    title         TEXT    NOT NULL,
    url           TEXT,
    published_at  INTEGER NOT NULL,
    details       TEXT    NOT NULL DEFAULT '{}',
    baseline      INTEGER NOT NULL DEFAULT 0,     -- 1 = already there on the first check: never alerted
    created_at    INTEGER NOT NULL,
    UNIQUE (source_id, kind, external_id)
  );

  CREATE TABLE deliveries (
    id                  INTEGER PRIMARY KEY,
    kind                TEXT    NOT NULL CHECK (kind IN ('alert', 'notice')),
    event_id            INTEGER REFERENCES events (id) ON DELETE CASCADE,
    follow_id           INTEGER REFERENCES follows (id) ON DELETE SET NULL,
    notice_key          TEXT UNIQUE,              -- notices only: sends each notice once
    notice_text         TEXT,
    destination         TEXT    NOT NULL,         -- 'channel:<id>' or 'dm:<user id>'
    status              TEXT    NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
    due_at              INTEGER NOT NULL,
    next_attempt_at     INTEGER NOT NULL,
    attempts            INTEGER NOT NULL DEFAULT 0,
    attempt_started_at  INTEGER,
    nonce               TEXT    NOT NULL,         -- same on every attempt, so Discord drops repeats
    payload             TEXT,                     -- JSON: the message exactly as first sent
    message_id          TEXT,
    sent_at             INTEGER,
    last_error          TEXT,
    created_at          INTEGER NOT NULL,
    UNIQUE (event_id, destination)
  );
  CREATE INDEX deliveries_waiting ON deliveries (status, next_attempt_at);

  CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );

  CREATE TABLE api_usage (
    service  TEXT    NOT NULL,
    day      TEXT    NOT NULL,                    -- UTC date, YYYY-MM-DD
    count    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (service, day)
  );
  `,
];
