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

  // Phase 3: digests, edited messages (a stream that ended), removed or
  // renamed sources, and the Spotify login. SQLite cannot change a CHECK
  // constraint, so deliveries is rebuilt with the same rows.
  `
  CREATE TABLE deliveries_v2 (
    id                  INTEGER PRIMARY KEY,
    kind                TEXT    NOT NULL CHECK (kind IN ('alert', 'notice', 'digest', 'edit')),
    event_id            INTEGER REFERENCES events (id) ON DELETE CASCADE,
    follow_id           INTEGER REFERENCES follows (id) ON DELETE SET NULL,
    notice_key          TEXT UNIQUE,              -- notices and digests: sends each one once
    notice_text         TEXT,
    destination         TEXT    NOT NULL,
    status              TEXT    NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
    due_at              INTEGER NOT NULL,
    next_attempt_at     INTEGER NOT NULL,
    attempts            INTEGER NOT NULL DEFAULT 0,
    attempt_started_at  INTEGER,
    nonce               TEXT    NOT NULL,
    payload             TEXT,
    message_id          TEXT,
    sent_at             INTEGER,
    last_error          TEXT,
    created_at          INTEGER NOT NULL,
    digest_id           INTEGER REFERENCES deliveries_v2 (id) ON DELETE SET NULL, -- alerts gathered into a digest
    edit_of             INTEGER REFERENCES deliveries_v2 (id) ON DELETE CASCADE,  -- edits: the message they change
    UNIQUE (event_id, destination)
  );
  INSERT INTO deliveries_v2 (
    id, kind, event_id, follow_id, notice_key, notice_text, destination, status,
    due_at, next_attempt_at, attempts, attempt_started_at, nonce, payload,
    message_id, sent_at, last_error, created_at
  )
  SELECT
    id, kind, event_id, follow_id, notice_key, notice_text, destination, status,
    due_at, next_attempt_at, attempts, attempt_started_at, nonce, payload,
    message_id, sent_at, last_error, created_at
  FROM deliveries;
  DROP TABLE deliveries;
  ALTER TABLE deliveries_v2 RENAME TO deliveries;
  CREATE INDEX deliveries_waiting ON deliveries (status, next_attempt_at);
  CREATE INDEX deliveries_digest ON deliveries (digest_id);
  CREATE INDEX deliveries_edit ON deliveries (edit_of);

  ALTER TABLE sources ADD COLUMN missing_since INTEGER;  -- the service says it no longer exists
  ALTER TABLE sources ADD COLUMN renamed_from TEXT;      -- its title before the last rename
  ALTER TABLE sources ADD COLUMN renamed_at INTEGER;

  -- Logins to services. The token is encrypted with APP_SECRET.
  CREATE TABLE connections (
    service     TEXT    PRIMARY KEY,
    account     TEXT,
    secret      TEXT    NOT NULL,
    scope       TEXT,
    granted_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,                 -- the login stops working then, whatever is refreshed
    updated_at  INTEGER NOT NULL
  );
  `,

  // Phase 4: releases whose time is known ahead (TV, anime, movies,
  // premieres), for /upcoming and for posting at air time. Replaced on each
  // check of the source; a row becomes an event when its time comes.
  `
  CREATE TABLE upcoming (
    id           INTEGER PRIMARY KEY,
    source_id    INTEGER NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
    kind         TEXT    NOT NULL,
    external_id  TEXT    NOT NULL,
    title        TEXT    NOT NULL,
    url          TEXT,
    airs_at      INTEGER NOT NULL,                -- when it goes out
    release_date TEXT,                            -- known only by its date: YYYY-MM-DD, local
    details      TEXT    NOT NULL DEFAULT '{}',
    updated_at   INTEGER NOT NULL,
    UNIQUE (source_id, kind, external_id)
  );
  CREATE INDEX upcoming_airs ON upcoming (airs_at);
  `,

  // Phase 5: page watches friends ask for, which wait for the owner, and
  // buttons on notices (the owner's Approve and Decline).
  `
  CREATE TABLE watch_requests (
    id          INTEGER PRIMARY KEY,
    user_id     TEXT    NOT NULL,
    channel_id  TEXT    NOT NULL,
    watch_id    TEXT    NOT NULL,                 -- the page, part and ignores
    title       TEXT    NOT NULL,
    link        TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'pending', -- pending, approved, declined
    created_at  INTEGER NOT NULL,
    decided_at  INTEGER
  );
  CREATE INDEX watch_requests_pending ON watch_requests (status, user_id);
  ALTER TABLE deliveries ADD COLUMN notice_actions TEXT;
  `,

  // Phase 6: personal settings, custom themes and text lines, more per-follow
  // settings, and why an alert waits (PLAN.md sections 4 and 7).
  `
  CREATE TABLE users (
    user_id      TEXT    PRIMARY KEY,           -- Discord ID
    time_zone    TEXT,                          -- NULL: the server's
    quiet_start  INTEGER,                       -- minutes after midnight, their time; NULL: none
    quiet_end    INTEGER,
    dm_theme     TEXT,                          -- NULL: the follow's theme
    follow_limit INTEGER,                       -- NULL: the server's
    updated_at   INTEGER NOT NULL
  );

  CREATE TABLE themes (
    id          TEXT    PRIMARY KEY,            -- what follows and settings point to
    name        TEXT    NOT NULL UNIQUE,
    data        TEXT    NOT NULL,               -- JSON: colours, fonts, corners, texture, layouts
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE templates (
    name        TEXT    PRIMARY KEY,
    text        TEXT    NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  ALTER TABLE follows ADD COLUMN card_size TEXT;  -- NULL: the category's or server's
  ALTER TABLE follows ADD COLUMN accent TEXT;     -- '#RRGGBB'; NULL: the theme's
  ALTER TABLE follows ADD COLUMN buttons TEXT;    -- JSON list; NULL: the server's

  -- Alerts: what they wait for ('daily', 'weekly' or 'quiet'); digests: which
  -- kind they are ('offline' when NULL). The note says why, for Activity.
  ALTER TABLE deliveries ADD COLUMN hold TEXT;
  ALTER TABLE deliveries ADD COLUMN note TEXT;
  CREATE INDEX deliveries_hold ON deliveries (hold, destination, status);
  `,

  // Rob Run (PLAN-ROBRUN.md section 4): each person's own settings on a
  // shared follow, follows that finished (a wiped server: kept, no longer
  // checked), and who an alert pings, chosen when it is queued.
  `
  ALTER TABLE subscribers ADD COLUMN options TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE follows ADD COLUMN ended_at INTEGER;  -- NULL: still running
  ALTER TABLE deliveries ADD COLUMN pings TEXT;     -- JSON user IDs; NULL: everyone pinged on the follow
  `,
];
