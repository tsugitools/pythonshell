# Repository Guidelines

## Before a release tag

A `v*` tag starts the desktop release build. Store screenshots and the App Review demo live in the repo and are easy to leave behind the UI.

Before creating a tag, or when asked to snap a tag or cut a release, stop. Do not run `git tag` yet. Remind the user to refresh the captures from the build that is about to be tagged:

- `desktop/store/apple/screenshot_01.png` — Mac App Store. 1280×800, 1440×900, 2560×1600, or 2880×1800.
- `desktop/store/microsoft/screenshot_01.png` — Microsoft Store.
- `desktop/store/apple/quick_demo_for_store.mov` — re-record the demo. The spoken script is `desktop/store/apple/quick_demo_for_store.txt`.
- If the recording is published again, update the YouTube URL in the App Review notes in `desktop/store/apple/listing.md`.

Current shot: edit `hello.py`, press Run, and see `hello py4e` in the shell. Captions are in `desktop/store/apple/listing.md` and `desktop/store/microsoft/listing.md`.

Create the tag only after the user says the screenshots and demo are updated, or they explicitly say to tag without them.
