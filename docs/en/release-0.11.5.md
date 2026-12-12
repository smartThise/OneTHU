# OneTHU 0.11.5

[中文](../release-0.11.5.md) · [Download](https://github.com/smartThise/OneTHU/releases/tag/v0.11.5)

OneTHU 0.11.5 updates the desktop and phone layouts, course registration, campus session recovery, and the local Gateway. Minimal, Practical, and Full modes are all available.

## Interface and Android

- **OneGUI glass** adapts to the window width, with native window integration on macOS and rendering suited to the capabilities of Windows and Android. Choose a material under **Settings → Appearance**.
- **Scrollable tabs** pair their text with theme-aware backgrounds in the compact layout. This covers the Tasks tabs before and after the selection indicator moves, as well as the tabs at the top of Settings. Android system icons follow the active appearance.
- **Live notifications on Android** can show upcoming classes and assignment deadlines. Lock-screen and status-bar presentation depend on notification permissions and device support.

## Sign-in and learning

When OneTHU returns to the foreground or refreshes data, it tries to verify and recover the local campus session. The current view refreshes when recovery succeeds. If the university requires a fresh sign-in or second factor, the app shows the relevant prompt. Optional services such as Tsinghua Cloud and Rain Classroom follow their own authorization flows.

## Course registration

The registration workspace shows the current university stage. During registration, green, yellow, and red timetable blocks highlight estimated admission chances. Drafts retain preference order, and submitted changes are checked against the university portal. Treat the percentages as estimates based on the current figures.

## Local Gateway and command line

Search for **OneTHU Gateway** in desktop Full mode to manage the local proxy, supported sites, and the browser indicator. The app guides you through enabling the listener, trusting the local CA, and applying the system proxy. Compatibility depends on the OS, existing proxy, and target app. See [Gateway architecture and platform support](https://github.com/smartThise/OneTHU/blob/v0.11.5/docs/en/architecture/gateway.md).

The standalone CLI and SDK are also at 0.11.5. The macOS ARM64 and Windows x64 CLI archives include the required runtime. See the [CLI, SDK, and MCP guide](onethu-cli.md).

## Upgrade

Get macOS Apple Silicon, Windows x64, and Android ARM64 installers from the [release page](https://github.com/smartThise/OneTHU/releases/tag/v0.11.5). The official signed Android APK can upgrade an existing OneTHU install. See [Getting started](getting-started.md) and [Troubleshooting](privacy-and-troubleshooting.md) for installation and recovery.
