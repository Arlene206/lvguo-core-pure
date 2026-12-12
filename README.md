# lvguo-core-pure

An anonymous, local-first edition of [lvguo-core](https://github.com/Arlene206/lvguo-core).

## Goals

- Keep the PC/Web and Android TV platforms.
- Do not require an account, phone number, QR login, or user identity.
- Store watch history, playback progress, favorites, and follow-up reminders locally.
- Keep upstream functionality required for browsing, search, playback, device registration, request signing, and playback authorization.
- Do not upload personal library data to an account cloud service.

## Project status

This repository is the target for the anonymous edition. The implementation is being migrated and adapted in small, testable steps; this initial commit records the product and architecture contract, not a claim that the full application has already been ported.

See [Anonymous mode design](docs/ANONYMOUS_MODE.md) for the implementation boundaries and acceptance criteria.

## Local-first behavior

Watch history, playback progress, favorites, and follow-up reminders are stored locally. The PC/Web client checks pending follow-ups when the list is opened and periodically while that page remains active; Android TV checks on startup and when the follow-up list is refreshed. Background checks are not guaranteed after an app or browser is closed.

## Platforms

- PC / Web
- Android TV

## License and attribution

This project is derived from lvguo-core and retains its upstream licensing and attribution requirements. See [LICENSE](LICENSE). Changes must remain compliant with GPL-3.0 and applicable third-party notices.
