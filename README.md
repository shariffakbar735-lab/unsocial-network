# Unsocial Network

Version 0.1.7 adds a desktop platform preview. Open **Communication** for rooms and transfers, **Developer** for projects and terminals, **Tools & Downloads** for compiler and container installations, and **Security** to inspect files, links and monitoring reports. The [implementation report](PLATFORM_IMPLEMENTATION.md) records which paths have been exercised on each platform.

Unsocial Network is a desktop file exchange with invite-only rooms, presence and chat. Both participants install the client. One creates a room, copies its invitation and shares it privately. The other selects **Join room** and pastes it. Select or drop files, then choose **Download** on the receiving desktop. **Transfers** shows progress and verification. **Show in folder** opens the saved file's location.

## Desktop downloads

Choose Windows, macOS or Linux on the download page. The desktop client includes its runtime and room service. [Download Unsocial Network](https://shariffakbar735-lab.github.io/unsocial-network/)

For an offline copy of the page, `npm run build:site` uses the release files and checksum manifest in `dist` and writes `build/download-site/index.html`.

| System | Download | How to open the app |
| --- | --- | --- |
| Windows x64 | Setup EXE | Run the installer, choose Install, then open Unsocial Network from Start. Setup installs for your Windows account. You can uninstall it from Installed apps. |
| macOS (Apple Silicon and Intel) | Mac PKG | Double-click the package and follow Installer. It selects your Mac’s chip automatically. Open Unsocial Network from Applications. |
| Ubuntu / Debian x64 | DEB | Open the package in Software Install and choose Install. Launch Unsocial Network from the app menu. Ubuntu's AppArmor profile is included. |
| Other Linux x64 | Portable TAR.GZ | Extract the folder to a path without spaces and run `./unsocial-network` inside it. Requires a graphical desktop, Chromium's system libraries and working sandbox support. |

These are unsigned release candidates. Windows may show a publisher warning and macOS may block the installer until Developer ID signing and notarization are in place. SHA-256 checksums accompany the downloads.

## Hosting and recovery

**Ethernet.** Connect the computers to the same wired LAN, or connect them directly and give each an IPv4 address on the same subnet. Open **Ethernet** and choose **Create wired room** beside the intended adapter. Share the invitation privately. On the other desktop, use **Join wired room** beside its adapter. Messages and files use this wired address. No internet connection is required.

**Local room server.** Creating a local room starts the included service. You can also start or stop it in **Settings → Local room server**. Stopping the service disconnects its rooms. Restarting it reopens rooms that have not expired.

**Room website.** In a room hosted on your desktop, select **Choose website folder** and choose the published site folder containing `index.html`. Members select **Open website** to view it inside the app. The host serves static HTML, scripts, styles, JSON, images, fonts and media over the room’s authenticated HTTPS connection. Choose a distribution folder containing only assets meant for the room. The preview supports local assets and links. External resources and backend runtimes are unsupported. Saved edits appear on reload. **Stop sharing**, leaving as the host, and stopping the server each end website sharing. Sharing a folder again requires selecting it again.

**Appearance and chat.** Choose from eight themes in **Settings → Desktop theme**. Hover over the text of a message or Tab to its **Copy** button to copy the message.

By default a room runs on its creator's desktop for 24 hours from creation. Participants need a network route to the address in the invitation. Allow the room host through the firewall on the intended private network. An invitation contains its access secret and, for a desktop host, the host's public CA certificate. Anyone who obtains it can join. The host can read shared content.

Keep the hosting app running. Its directory button closes the room view while the host service continues. A host restart on the same network address and saved port restores unexpired rooms and files. A standalone HTTPS server supports internet rooms and operates independently of the creator. See DEPLOYMENT.md in the source tree. No hosted service subscription is included.

**Switch rooms.** Select **Workspace** at the top or **Rooms** in the sidebar to see the rooms you have joined or created. Open another room or join one with an invitation. You stay online in each connected room, background transfers continue, and each room keeps its own chat draft while the app is open. **Leave** removes you from the room you are viewing.

Downloads go to the Unsocial Network subfolder of Downloads by default. Settings lets you choose a different folder and change transfer concurrency. The final publication step requires a filesystem supporting hard links. Retry uses the server's confirmed upload offset or the local partial download. A source file must remain available and unchanged. Credentials and queue metadata use the OS credential service when available. Memory-only sessions show their storage status in Settings.

## Development

Open **Development** to create or open a folder, edit multiple UTF-8 files in tabs, save with Ctrl/Cmd+S, or preview a local website. **New sandbox** creates a separate saved project with HTML, CSS and JavaScript. Its preview uses an isolated renderer with external network requests and native project tasks disabled. The JavaScript scratchpad includes compilation, breakpoints, local variables and stepping. In a regular project with a package.json, **Project tasks** lists npm scripts and dependency installation. Running these tasks requires Node.js and npm, and uses your operating-system account permissions.

**Import GitHub** downloads a snapshot of a branch, tag or commit. Public repositories work immediately. For a private repository, connect your account with a fine-grained token with read access to repository contents. A snapshot includes the source files. Git history, submodule contents and external dependencies require separate setup. You can edit the source offline. Offline builds also need their dependencies available locally. **Install skills into project** downloads instructions and supporting files into the project's .agents/skills folder.

**AI mode** proposes file changes for review. Choose Ollama to run locally, or enter an OpenAI or Anthropic API key and model ID. Select the files and skills to include, describe the change, review the original and proposed contents, then apply each file. Local model settings include available RAM, model storage, graphics and battery. Install Ollama and download a suggested model before working offline. Small models can run on CPU. Cloud providers require internet access and bill the API account separately.

## Network and security

**Rooms** contains the directory, Ethernet connections and transfer queue. Each received file is checked against its expected SHA-256 digest and scanned with Microsoft Defender on Windows or an installed ClamAV scanner. Detections block release. An unavailable engine, an executable filename or a suspicious image structure holds the file for review. Users can retry the scan or explicitly save an unverified file when no detection has blocked it. PNG and JPEG checks flag certain malformed structures and appended data. A re-encoded preview omits original metadata and trailing bytes. Antivirus and image inspection cannot detect every threat or prove that pixels contain no hidden message.

**Network & security** can inspect local files, review addresses pasted or found in chat, and optionally check a public hostname with VirusTotal using your API key. A domain report cannot establish that a specific page is legitimate. The local service inventory lists TCP listeners using the operating system. Installing Nmap enables a check of common TCP ports on this computer’s loopback interface. Open Nmap or Burp XML, PCAP/PCAPNG captures and Splunk or Wazuh JSON exports to review results locally. Installing TShark adds protocol statistics to capture summaries.

Version 0.1.5 and later check for available updates at launch and every six hours. **Settings → Check for updates** checks on demand. The banner opens the Microsoft Store listing for Store users or the published release for direct installations. Older installations need to receive this version once before they can show the banner.

Use Node.js 24 LTS and the Go version in `server/go.mod`. Run `npm ci`, `npm run build:server` and `npm start` from the project root. Run `npm test` for service and transfer checks and `npm run test:desktop` for desktop integration. Build a portable archive with `npm run package -- win32 x64`, `npm run package -- linux x64`, `npm run package -- darwin arm64` or `npm run package -- darwin x64`. Builds verify the Electron runtime archive against the checksums in the locked Electron package.

The native packaging scripts consume those intermediate builds. On Windows, run `packaging/windows/build.ps1` with Inno Setup 6.3 or newer available. On macOS, build both Mac architectures, then run `bash packaging/macos/build.sh` to create the single PKG. On a Debian-based build machine, run `bash packaging/linux/build.sh` after building Linux x64. Public installers are tested in the desktop release workflow.

