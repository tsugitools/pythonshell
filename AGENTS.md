# Repository Guidelines

## Git

This repo has no real CI. Unless the user says otherwise, work on `main`. Do not create a feature branch, open a pull request, or push unless asked. Do not commit unless the user asks.

## Before a release tag

A `v*` tag starts the desktop release build. Store screenshots and the App Review demo live in the repo and are easy to leave behind the UI.

Every screenshot and demo file name includes the app version. Keep the older version's files. Add a new file for the version you are about to tag.

Before creating a tag, or when asked to snap a tag or cut a release, stop. Do not run `git tag` yet. Remind the user to refresh the captures from the build that is about to be tagged:

- `desktop/store/apple/screenshot_01-<version>.png` — Mac App Store, only when that store is part of the release. 1280×800, 1440×900, 2560×1600, or 2880×1800. 0.9.6 does not update Apple. The copy on disk stays `screenshot_01-0.9.5.png`.
- `desktop/store/microsoft/screenshot_01-<version>.png` — Microsoft Store, only when that store is part of the release. 0.9.6 updates Microsoft. The screenshot is `screenshot_01-0.9.6.png`.
- `desktop/store/apple/PythonShell-<version>-AppStore-Demo.mov` — re-record the demo when Apple is part of the release. 0.9.6 does not re-record it. The spoken script is `PythonShell-<version>-AppStore-Demo.txt`.
- If the recording is published again, update the YouTube URL in the App Review notes in `desktop/store/apple/listing.md`.

Current shot: edit `hello.py`, press Run, and see `hello py4e` in the shell. Captions are in `desktop/store/apple/listing.md` and `desktop/store/microsoft/listing.md`.

Create the tag only after the user says the screenshots and demo are updated, or they explicitly say to tag without them.
