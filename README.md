# Quo for Linux (unofficial)

> **Not affiliated with or endorsed by Quo.** "Quo" is a trademark of its owner. This app loads Quo's own web app at my.quo.com and adds Linux desktop integration around it.

A standalone desktop app for [Quo](https://my.quo.com) (formerly OpenPhone) on Linux. It runs Quo's web app in its own window (not a browser tab), opens `tel:` and `callto:` links, and lets you pick your microphone and speaker.

Quo doesn't make an official Linux app. This is a wrapper around their web app, so you sign in with your normal Quo account.

## Install

Download from the [latest release](https://github.com/YungSchmuel/quo-linux/releases/latest).

**Arch / CachyOS / EndeavourOS / Manjaro**

**Why isn't this on the AUR yet?** The AUR has temporarily paused all new account registrations while it deals with a wave of automated sign-ups, so the package can't be published until registration reopens. The packaging is ready and will go up as `quo-linux` as soon as it does. Until then, use either option below. Both install the same app.

*Option 1: build the native package (recommended).* It uses Arch's system `electron`, so it's tiny and follows your system's Electron updates.

```sh
sudo pacman -S --needed git base-devel pacman-contrib
git clone https://github.com/YungSchmuel/quo-linux.git
cd quo-linux/packaging/aur/quo-linux
updpkgsums        # fetches the release tarball and fills in its checksum
makepkg -si       # builds and installs; pulls in electron automatically
```

To update later, `git pull` in the repo, then run `updpkgsums && makepkg -si` again in the same folder.

*Option 2: the prebuilt package from the release.* It bundles its own Electron, so it's larger (about 90 MB).

```sh
sudo pacman -U ./quo-linux-<version>-x64.pacman
```

To uninstall either one: `sudo pacman -R quo-linux`

**Debian / Ubuntu / Mint / Pop!_OS**

```sh
sudo apt install ./quo-linux-<version>-amd64.deb
```

**Fedora / openSUSE / RHEL**

```sh
sudo dnf install ./quo-linux-<version>-x86_64.rpm      # openSUSE: sudo zypper install ./quo-linux-<version>-x86_64.rpm
```

**Any distro (AppImage)**

```sh
chmod +x quo-linux-<version>-x86_64.AppImage
./quo-linux-<version>-x86_64.AppImage
```

Wayland/X11 flags for the Arch package go in `~/.config/electron-flags.conf`.

If the AppImage won't start, install FUSE 2 (`sudo apt install libfuse2t64`, or `libfuse2` on older releases).

On first launch the app makes itself the handler for phone links. To redo it, use **Quo → Set as default app for phone links**, or run:

```sh
xdg-mime default quo-linux.desktop x-scheme-handler/tel
xdg-mime default quo-linux.desktop x-scheme-handler/callto
```

Firefox may still ask which app to use the first time you click a number. Pick Quo and tick "Always use". In Chrome, set the handler once in `chrome://settings/handlers` if a site registered itself for tel:.

## Using it

- **Click a phone number** anywhere: Quo comes to the front and opens its dialer with the number filled in, the same way the Windows app does: the app gives Quo the same desktop hook its official app uses, so there's no reload. Press Enter or click Call.
- **Which line calls go out on:** Quo's dialer uses the line that's open in Quo. To always use one line (say, your main line), open it in Quo, then choose **Quo → Phone links call from → Pin the line that is open now**.
- **Auto-call:** turn on **Quo → Auto-call after opening a tel: link** to press Enter for you.
- **Dial from clipboard:** copy a number and press **Ctrl+Shift+D**.
- **Audio → Microphone / Speaker:** pick a device. This applies to the next call and to a call already in progress. "System default" follows your PipeWire/PulseAudio default.
- **Tray:** closing the window keeps Quo running so incoming calls still ring. Quit from the tray or **Quo → Quit**. On GNOME, the tray icon needs the AppIndicator extension; otherwise just launch Quo again to bring the window back.
- **Start at login:** **Quo → Start at login** (starts hidden in the tray).

Settings live in `~/.config/Quo/settings.json`.

## If "Verify you are human" won't pass

Turn on **Quo → Safe mode**. The app restarts and loads Quo with none of its own code in the page. Sign in, then turn Safe mode off again (you stay signed in). If it fails in Safe mode too, click **Troubleshoot** under the checkbox and note the error code.

## If the dialer doesn't fill in

The app opens Quo's dialer the same way you would (Alt+C). If Quo changes its layout and that stops working, the app copies the number and shows a notification, so you can paste it with Ctrl+V.

## Download

Every release on the [Releases page](https://github.com/YungSchmuel/quo-linux/releases) has an AppImage, .deb, .rpm, Arch .pacman package and a tar.gz.

## How this was made

Most of the code and packaging in this repository was written with help from an AI coding assistant (Claude) and then tested and reviewed by the maintainer.

## Build from source

```sh
npm install
npm start           # run it
npm run check       # syntax check + unit tests
npm run dist        # build AppImage + .deb into dist/
```

To test against another URL: `QUO_LINUX_URL=https://... npm start`.
