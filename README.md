# lvguo-core-pure

An anonymous, local-first edition of [lvguo-core](https://github.com/Arlene206/lvguo-core).

## Goals

- Keep the PC/Web and Android TV platforms.
- Do not require an account, phone number, QR login, or user identity.
- Store watch history, playback progress, favorites, and follow-up reminders locally.
- Keep upstream functionality required for browsing, search, playback, device registration, request signing, and playback authorization.
- Do not upload personal library data to an account cloud service.

## Project status

The anonymous Core actions and both host integrations are implemented in the repository. CI checks the Rust workspace and builds the Android TV APK on each change. Real-device playback, persistence across upgrades, and cross-platform acceptance still require runtime verification; a successful build is not treated as proof of those behaviors.

See [Anonymous mode design](docs/ANONYMOUS_MODE.md) for the implementation boundaries and acceptance criteria.

## Local-first behavior

Watch history, playback progress, favorites, and follow-up reminders are stored locally. The PC/Web client checks pending follow-ups when the list is opened and periodically while that page remains active; Android TV checks on startup and when the follow-up list is refreshed. Background checks are not guaranteed after an app or browser is closed.

## Platforms

- PC / Web
- Android TV

## License and attribution

This project is derived from lvguo-core and retains its upstream licensing and attribution requirements. See [LICENSE](LICENSE). Changes must remain compliant with GPL-3.0 and applicable third-party notices.
