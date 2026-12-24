# Ghost-Band

[![version](https://img.shields.io/badge/version-0.5.10-blue)](manifest.json)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

<p align="center">
  <strong>Language / 言語:</strong> <a href="#english">English</a> | <a href="#japanese">日本語</a>
</p>

---

<a id="english"></a>

## English

Ghost-Band is a Chrome extension prototype for pointing at a shared browser
tab during a meeting. The host shares selected tabs; participants open a
participant page (no extension needed), join with a 6-digit code, and can
point and annotate on the shared screen without ever editing the original
page. Annotations can be kept after the meeting as a record HTML, PDF, or
Markdown, and a saved session can be resumed later.

This is a prototype under active trial, not a store release. The latest
version is available as a zip on the
[GitHub Releases page](https://github.com/masanori-satake/Ghost-Band/releases);
unzip it and load the folder as an unpacked extension (steps 2-3 below).

## Try it

Prerequisites: Chrome (or another Chromium browser), and a Pusher app of
your own (client events enabled) for network joining. Host and
participants must be on the same LAN; there is no STUN/TURN, so NAT
traversal does not work.

1. Clone this repository.
2. Copy `pusher-config.example.js` to `pusher-config.js` and fill in your
   Pusher app's `appId`, `key`, `secret`, and `cluster`.
   `pusher-config.js` is git-ignored; never commit it.
3. Open `chrome://extensions`, enable Developer mode, choose "Load
   unpacked", and select the repository root folder.
4. Share a tab from the Ghost-Band button, open the host (reception) page,
   and share the invite link or 6-digit code with participants.
5. Participants open the participant page and enter the code:
   <https://masanori-satake.github.io/meeting-pointer/>
   (This hosted page is configured for the author's Pusher app. If you use
   your own Pusher app, build your own participant page with
   `node tools/build-standalone.js` and hand out the generated
   `participant-standalone.html` instead. The generated file embeds your
   secret, so do not commit or publish it as-is.)

Without Pusher configuration the extension still loads, but network
acceptance/joining stays disabled with a configuration warning. A manual
connection-code exchange is available as a fallback.

## Limitations

- Same LAN only (direct WebRTC, no STUN/TURN).
- Joining uses Pusher for the initial rendezvous; screen images and
  annotations travel over the direct WebRTC connection, not Pusher.
- The participant sees the host's viewport as still images, not video.
- `chrome://` pages and the Chrome Web Store cannot be shared.
- Split-view tabs are not supported.

## Development

- `npm test` runs the unit tests (`tools/archive-test.js`).
- E2E checks live in `tools/` and need puppeteer-core plus a Chromium
  that can load extensions; see the header comment of each file.
- Mechanism and design notes: [docs/mechanism.md](docs/mechanism.md) and
  [docs/development-notes.md](docs/development-notes.md) (Japanese).

## License

MIT. See [LICENSE](LICENSE).

---

<a id="japanese"></a>

## 日本語

Ghost-Bandは、会議で共有されているブラウザタブを参加者が指して注釈できる
Chrome拡張の試作です。ホストが選んだタブを共有し、参加者は拡張なしで
参加者ページを開いて6桁コードで参加し、原本には触れずにポインターや
注釈で示せます。会議後の注釈は記録HTML・PDF・Markdownとして残せて、
保存したセッションを次回に再開することもできます。

ストア公開版ではなく、実地で試している段階の試作です。最新版は
[GitHub Releases](https://github.com/masanori-satake/Ghost-Band/releases)
からzipで入手できます。展開して、下記の手順2〜3でフォルダを
パッケージ化されていない拡張として読み込んでください。

## 試し方

前提: Chrome（またはChromium系ブラウザ）と、ネットワーク参加に使う
自分のPusherアプリ（クライアントイベント有効）。ホストと参加者は
同じLANにいる必要があります。STUN/TURNは使わないため、NAT越えは
できません。

1. このリポジトリをcloneする。
2. `pusher-config.example.js` を `pusher-config.js` にコピーし、自分の
   Pusherアプリの `appId`・`key`・`secret`・`cluster` を入れる。
   `pusher-config.js` はgitignore対象なので、コミットしないこと。
3. `chrome://extensions` を開き、デベロッパーモードをONにして
   「パッケージ化されていない拡張機能を読み込む」でリポジトリの
   ルートフォルダを選ぶ。
4. Ghost-Bandボタンからタブを共有し、受付画面を開いて、招待リンク
   または6桁コードを参加者へ渡す。
5. 参加者は参加者ページを開いてコードを入力する:
   <https://masanori-satake.github.io/meeting-pointer/>
   （この公開ページは作者のPusherアプリ向け設定です。自分のPusher
   アプリを使う場合は `node tools/build-standalone.js` で参加者ページを
   生成し、`participant-standalone.html` を渡してください。生成物には
   secretが埋め込まれるため、そのままコミット・公開しないこと。）

Pusher設定が無いままでも拡張は読み込めますが、ネットワーク受付・参加は
設定警告が出て使えません。予備として接続コードの手渡し方式があります。

## 制限

- 同じLAN内のみ（WebRTC直接接続、STUN/TURNなし）。
- 参加の出会いにPusherを使います。画面と注釈はPusherを通らず、
  WebRTC直接接続で運ばれます。
- 参加者が見るのはホスト表示範囲の静止画で、動画ではありません。
- `chrome://` ページやChrome Web Storeは共有できません。
- 分割表示（Split View）のタブはサポートしません。

## 開発

- `npm test` で単体テスト（`tools/archive-test.js`）を実行します。
- E2Eは `tools/` にあり、puppeteer-coreと拡張を読み込めるChromiumが
  必要です。各ファイル冒頭のコメントを参照してください。
- 仕組みと開発記録: [docs/mechanism.md](docs/mechanism.md)、
  [docs/development-notes.md](docs/development-notes.md)。

## ライセンス

MIT。[LICENSE](LICENSE) を参照してください。
