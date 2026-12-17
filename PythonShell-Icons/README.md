# PythonShell icon kit

Extract at the repository root and ask Cursor Agent to follow Cursor-Prompt.md. The build folder models electron-builder defaults. Merge selectively to preserve your project configuration.

| Location | Purpose |
|---|---|
| source/PythonShell.png | Original 1254 px transparent artwork |
| build/icon.icns | Mac and Mac App Store bundle icon, with optical margins |
| mac/ | Alternative iconutil and Xcode inputs |
| build/icon.ico | Windows executable and installer, ten sizes from 16 to 256 px |
| build/icon.png | 1024 px general-purpose artwork |
| build/appx/ | StoreLogo, Square44x44Logo, Square150x150Logo and Wide310x150Logo plus optional SmallTile, LargeTile and SplashScreen |
| optional/scaled/ | 125%, 150%, 200% and 400% Windows resource variants |
| store/windows/ | Square PNGs for matching Partner Center listing fields |
| web/ | Favicon and transparent PNGs for regular web icons |

For Mac App Store distribution check the icon in the uploaded build and App Store Connect preview. For Microsoft Store distribution check Partner Center for separately maintained listing art in each language. Replace old logos in matching fields and preview before submission. No release has been uploaded.

To regenerate, run `python3 export.py` with Pillow installed. This overwrites derived files inside the kit. On macOS you can also run `iconutil -c icns mac/PythonShell.iconset -o build/icon.icns`.

[Electron-builder Windows assets](https://www.electron.build/docs/msix/)
