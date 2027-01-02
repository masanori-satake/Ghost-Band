# Ghost-Band

[![version](https://img.shields.io/badge/version-0.6.40-blue)](manifest.json)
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
Markdown, and a saved meeting can be resumed later.

This is a prototype under active trial, not a store release. The latest
version is available as a zip on the
[GitHub Releases page](https://github.com/masanori-satake/Ghost-Band/releases);
unzip it and load the folder as an unpacked extension (step 2 below).

## Try it

Prerequisites: Chrome (or another Chromium browser). Host and
participants must be on the same LAN; STUN is used so both sides
start outbound checks, but there is no TURN relay, so NAT
traversal is not guaranteed.

1. Clone this repository (or unzip the latest release).
2. Open `chrome://extensions`, enable Developer mode, choose "Load
   unpacked", and select the repository root folder. No secret setup
   is needed: `src/lib/ghost-band-config.js` holds only public settings
   (Pusher app key, cluster, auth endpoint URL). The Pusher secret
   lives only in the auth endpoint (`auth-worker/`), which registers
   meetings, verifies join codes, and signs channel subscriptions.
3. Share a tab from the Ghost-Band button, open the host (reception) page,
   and share the invite link or 6-digit code with participants.
4. Participants open the participant page and enter the code:
   <https://masanori-satake.github.io/Ghost-Band/>

If the auth endpoint or Pusher is unreachable, a manual
connection-code exchange is available as a fallback.

## Agent participation

An AI agent can join as a participant without a browser and place
annotations (symbols, lines, markers, sticky notes) on the shared
page. The host controls this with the "エージェントの参加"
(agent participation) setting in the "設定" (settings) section of the reception page
or the popup; it is on by
default until release and can be switched during a meeting.

The skill is bundled in the release zip under
`skills/ghost-band-agent/` (`SKILL.md` plus
`scripts/agent-join.mjs`, Node.js 22+, no extra install). Hand the
agent the request text the participant page generates (join code,
display name, target page and page ID, and the request); the agent
follows the skill to join and annotate. If the agent cannot open
the target URL (for example a page that needs permission), it can
ask the host for the shared page's visible text instead; no
credentials are ever handed to the agent.

## Limitations

- Same LAN assumed (direct WebRTC with STUN, no TURN relay;
  NAT traversal is not guaranteed).
- Joining uses Pusher for the initial rendezvous; screen images and
  annotations travel over the direct WebRTC connection, not Pusher.
- The participant sees the host's viewport as still images, not video.
- `chrome://` pages and the Chrome Web Store cannot be shared.
- Split-view tabs are not supported.

## Development

- `npm test` runs the unit tests (tools/*-test.js plus the auth-worker tests).
- E2E checks live in `tools/` (`npm run e2e:host-participant` etc.)
  and need puppeteer-core plus a Chromium that can load extensions;
  see the header comment of each file. CI runs the host-participant,
  archive, and layout E2E checks (not required checks).
- Mechanism and design notes: [docs/mechanism.md](docs/mechanism.md)
  (Japanese).

## License

MIT. See [LICENSE](LICENSE).

Button icons are Material Symbols by Google, licensed under the
Apache License 2.0 (<https://github.com/google/material-design-icons>).

---

<a id="japanese"></a>

## 日本語

Ghost-Bandは、会議で共有されているブラウザタブを参加者が指して注釈できる
Chrome拡張の試作です。ホストが選んだタブを共有し、参加者は拡張なしで
参加者ページを開いて6桁の招待コードで参加し、原本には触れずにポインターや
注釈で示せます。セッション後の注釈は記録HTML・PDF・Markdownとして残せて、
保存したセッションを次回に再開することもできます。

ストア公開版ではなく、実地で試している段階の試作です。最新版は
[GitHub Releases](https://github.com/masanori-satake/Ghost-Band/releases)
からzipで入手できます。展開して、下記の手順2でフォルダを
パッケージ化されていない拡張として読み込んでください。

## 試し方

前提: Chrome（またはChromium系ブラウザ）。ホストと参加者は
同じLANにいることが前提です。STUNは使いますがTURN（中継）は
使わないため、NAT越えは保証しません。

1. このリポジトリをcloneする（または最新Releaseのzipを展開する）。
2. `chrome://extensions` を開き、デベロッパーモードをONにして
   「パッケージ化されていない拡張機能を読み込む」でリポジトリの
   ルートフォルダを選ぶ。secretの設定は不要です。
   `src/lib/ghost-band-config.js` には公開設定（Pusher app key・cluster・
   認証サーバーURL）だけが入っています。Pusher secretは認証
   エンドポイント（`auth-worker/`）側だけにあり、セッション登録・
   招待コード検証・チャネル認証署名を担います。
3. Ghost-Bandボタンからタブを共有し、セッション画面を開いて、招待リンク
   または6桁の招待コードを参加者へ渡す。
4. 参加者は参加者ページを開いて招待コードを入力する:
   <https://masanori-satake.github.io/Ghost-Band/>

認証サーバーやPusherに届かない環境では、予備として接続コードの
手渡し方式があります。

## エージェントの参加

AIエージェントがブラウザを介さず参加者として入り、共有ページに
注釈（記号・線・マーカー・付箋）を置けます。許可はセッション画面とポップアップの「設定」にある
「エージェントの参加」でホストが決めます。既定は
リリースまでオンで、セッション中にも切り替えられます。

スキル一式はRelease zipの `skills/ghost-band-agent/` に同梱されて
います（`SKILL.md` と `scripts/agent-join.mjs`、Node.js 22以上、
追加インストール不要）。参加者ページが作る依頼文（招待コード、
表示名、対象ページとページID、依頼）をエージェントへ渡すと、
スキルに従って参加し注釈を置きます。対象URLをエージェントが
開けない場合（権限が要るページ等）は、ホストへ共有ページの
見えるテキストを問い合わせて受け取れます。権限そのものを
エージェントへ渡すことはありません。

## 制限

- 同じLAN内が前提（WebRTC直接接続、STUNあり・TURNなし。
  NAT越えは保証しない）。
- 参加時の接続にPusherを使います。画面と注釈はPusherを通らず、
  WebRTC直接接続で運ばれます。
- 参加者が見るのはホスト表示範囲の静止画で、動画ではありません。
- `chrome://` ページやChrome Web Storeは共有できません。
- 分割表示（Split View）のタブはサポートしません。

## 開発

- `npm test` で単体テスト（tools/*-test.js と auth-worker のテスト）を実行します。
- E2Eは `tools/` にあり（`npm run e2e:host-participant` 等）、
  puppeteer-coreと拡張を読み込めるChromiumが必要です。各ファイル冒頭の
  コメントを参照してください。CIでは host-participant・archive・
  layout のE2Eが回ります（必須チェックではありません）。
- 仕組み資料: [docs/mechanism.md](docs/mechanism.md)。

## ライセンス

MIT。[LICENSE](LICENSE) を参照してください。

ボタンアイコンはGoogleのMaterial Symbolsで、Apache License 2.0
（<https://github.com/google/material-design-icons>）です。
