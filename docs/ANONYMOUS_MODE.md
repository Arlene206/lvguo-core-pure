# Anonymous mode design

## Product contract

The pure edition is anonymous by default. Users can browse, search, inspect details, play supported media, and manage their personal library without signing in.

The following user data is local-only:

- Watch history
- Playback progress / resume position
- Favorites
- Follow-up (release) reminders
- Local preferences

No account cloud synchronization is provided in this edition.

## Reservation becomes local follow-up

The upstream reservation API is an account-scoped subscription service. It is not equivalent to a local reminder. The pure edition must not call the upstream subscribe/list endpoints or report a local action as an upstream subscription.

Replace it with a local follow-up list:

- Save the series identifier, title, cover, and any known release metadata locally.
- Add, list, and remove follow-up entries without authentication.
- When possible, refresh release/episode availability for both pending and already-released entries using ordinary public detail/catalog APIs; only a strict episode-count increase is a new update.
- Notify the user when a watched/followed title gains playable episodes.
- Clearly show the last checked time and distinguish “new episodes detected” from an upstream-confirmed release schedule.

Initial notification behavior:
- Check on application startup.
- Check periodically while the app is active.
- Do not promise background checks while a browser is closed or an Android TV host has suspended the app.

## Authentication boundary

Remove user-account features:
- QR-code account login and polling
- Phone-number login and verification
- Logout / account session UI
- Account-only cloud history, favorites, progress sync, and reservations

Preserve non-user authentication mechanisms when required:
- Device registration / device identifiers
- Request signing and anti-abuse parameters
- Playback authorization, stream parsing, and source-specific tokens

A device identity used to satisfy an upstream protocol is not a user account. Audit call sites before deleting shared auth code.

## Platform storage

Use the Core local-library actions as the source of truth, with host-appropriate persistence:
- Core: persist history/progress, favorites, and follow-ups under the configured device data directory using the existing protected local-file storage helpers.
- PC/Web: use the Core API as the durable local store; localStorage remains a disposable UI/cache layer, not the source of truth.
- Android TV: keep the existing app-private mirror for fast rendering and migrate Android-only legacy rows into the Core local library before replacing the mirror.
- Never sync these records to an account cloud endpoint.

The storage contract must support create/list/delete/update operations and stable IDs. Avoid storing secrets or user credentials.

## Core action contract

Keep or adapt these actions so both hosts can use the same anonymous behavior:

- `history.list`, `history.delete`
- `favorites.list`, `favorite.set`
- `progress.report` (local persistence only)
- `reservations.list`, `reservation.set` (compatibility names may remain temporarily, but semantics become local follow-up)

No action above may require a logged-in user.

Remove account login actions from the public SDK contract after all host callers are migrated. During migration, avoid silently returning success for unsupported cloud operations.

## Acceptance criteria

1. Fresh install can browse, search, open details, and play without login.
2. Favorite add/remove and list work offline after the title metadata is available.
3. Watch history and resume progress persist across app restarts.
4. Follow-up add/list/remove work without login and persist locally.
5. Follow-up checks detect newly available episodes when the catalog API exposes them.
6. PC/Web and Android TV have equivalent user-visible library behavior.
7. No account login UI or account-only endpoint is invoked in normal anonymous use.
8. Device/request signing and playback authorization still work.
9. Automated tests cover the follow-up episode-increase decision and CI builds both Rust and Android TV; persistence, migration, duplicate follow-ups, deletion, and no-login behavior still need broader automated/runtime coverage.
10. Preserve GPL-3.0 and upstream attribution notices.
