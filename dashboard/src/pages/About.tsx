import { Page, Section } from '../components/ui.js';
import { useSession } from '../session.js';

// Credits the services ask for (PLAN.md sections 5 and 8). TMDB's logo stays
// smaller than the app's own mark, and says nothing about endorsement.

export function About() {
  const { session } = useSession();
  return (
    <Page
      title="About"
      intro={`AK Notifier ${session.version}. Alerts for one Discord server.`}
    >
      <div className="about">
        <div className="about-mark">
          <img src="/favicon.svg" alt="" width="72" height="72" />
          <p>Built for this server. Every card is drawn on your own machine.</p>
        </div>
        <Section title="Data from">
          <ul className="credits">
            <li className="credit-tmdb">
              <a
                href="https://www.themoviedb.org/"
                rel="noreferrer noopener"
                target="_blank"
              >
                <img src="/tmdb.svg" alt="TMDB" width="88" height="11" />
              </a>
              <p>
                This product uses the TMDB API but is not endorsed or certified
                by TMDB.
              </p>
            </li>
            <li>
              <p>
                TV schedules from{' '}
                <a
                  href="https://www.tvmaze.com/"
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  TVmaze
                </a>
                , used under{' '}
                <a
                  href="https://creativecommons.org/licenses/by-sa/4.0/"
                  rel="noreferrer noopener license"
                  target="_blank"
                >
                  CC BY-SA 4.0
                </a>
                .
              </p>
            </li>
            <li>
              <p>
                Game deals from{' '}
                <a
                  href="https://isthereanydeal.com/"
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  IsThereAnyDeal
                </a>
                , shown as it gives them.
              </p>
            </li>
            <li>
              <p>
                Free games via{' '}
                <a
                  href="https://www.gamerpower.com/"
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  GamerPower
                </a>
                .
              </p>
            </li>
            <li>
              <p>
                Rob Run servers: data from{' '}
                <a
                  href="https://metaforge.app/rob-run/servers"
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  MetaForge
                </a>
                .
              </p>
            </li>
            <li>
              <p>
                Anime from{' '}
                <a
                  href="https://anilist.co/"
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  AniList
                </a>
                . Manga chapters from{' '}
                <a
                  href="https://mangadex.org/"
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  MangaDex
                </a>
                , credited to each scanlation group.
              </p>
            </li>
            <li>
              <p>
                Videos, streams and podcasts from YouTube, Twitch and Spotify.
                Patch notes from Steam, Minecraft versions from Mojang, and
                Paper builds from PaperMC.
              </p>
            </li>
          </ul>
        </Section>
        <Section title="Privacy">
          <p>
            This dashboard only opens inside your Tailscale network, for your
            Tailscale login. The bot keeps its data in one file on your server;
            Settings makes a backup of it.
          </p>
        </Section>
      </div>
    </Page>
  );
}
