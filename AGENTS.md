# AGENTS.md

Ghost-Band（Band系列）のChrome拡張試作。ホストが選んだタブを共有し、
参加者は原本に触れずポインターと注釈で示す。参加者側の言葉は
「ポインター」で「レーザー」ではない。

## 構成

- リポジトリのルートが拡張のルート（`manifest.json` はルート）。
  cloneしてそのまま「パッケージ化されていない拡張機能」として
  読み込める形を保つ。`projects/app` 構成へ寄せない。
- 仕組み資料は `docs/mechanism.md`、試作期の開発記録は
  `docs/development-notes.md`。
- 認証エンドポイントは `auth-worker/`（Cloudflare Workers +
  Durable Objects、設計書は `docs/auth-endpoint-design.md`）。
  クライアント切替済み（0.6.0）: secretはエンドポイント側だけにあり、
  クライアントは公開設定 `ghost-band-config.js` のみを持つ。
- 参加者ページの公開URLは
  <https://masanori-satake.github.io/Ghost-Band/>
  （このリポジトリのGitHub Pages。単一HTMLを生成して
  `.github/workflows/deploy-pages.yml` で公開する。
  旧URL meeting-pointer/ は新URLへの案内に置き換え済み）。

## secret

- クライアントにsecretは無い。公開設定は `ghost-band-config.js`
  （app key・cluster・エンドポイントURL・参加者ページURL）で、
  追跡してよい。旧 `pusher-config.js` と生成物
  `participant-standalone.html` はgitignore対象のまま。
- secret実値をコミット・出力・記録しない。
  `scripts/check_no_secret.py` が混入を検査する。
  `auth-worker/.dev.vars` も追跡禁止（見本は `.dev.vars.example`）。

## 版と確認

- 版は `manifest.json`・`package.json`・READMEバッヂで揃える
  （`npm run update-version -- <X.Y.Z>`、`scripts/check_version.py`）。
- 拡張の動作が変わる変更では版を上げる。
- 単体テストは `npm test`。E2Eは `tools/`（puppeteer-coreと
  拡張を読み込めるChromiumが必要。各ファイル冒頭を参照）。
- 参加者ページに影響する変更では
  `node tools/build-standalone.js` で再生成し、公開URL側も
  再公開して確認する（手順は `docs/development-notes.md`）。
