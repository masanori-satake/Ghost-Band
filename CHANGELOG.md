# Changelog

All notable changes to Ghost-Band are documented here.
このプロジェクトの notable な変更はここに記録します。

## [Unreleased]

### English

- Added the authentication endpoint (`auth-worker/`, Cloudflare
  Workers + Durable Objects) that will hold the Pusher secret
  server-side: meeting registration, join-code verification with
  brute-force lockout, Pusher channel auth signing, reissue and
  close. Design notes moved to `docs/auth-endpoint-design.md`.
  The extension and participant page are unchanged in this step;
  client migration and deployment come next. No version bump.

### 日本語

- Pusher secret をサーバー側へ寄せるための認証エンドポイント
  （`auth-worker/`、Cloudflare Workers + Durable Objects）を追加した。
  会議登録、総当たりロック付きの参加コード検証、Pusher チャネル
  認証署名の発行、再発行、受付終了を担う。設計書は
  `docs/auth-endpoint-design.md` へ移した。拡張と参加者ページは
  この段階では変更なしで、クライアント切替とデプロイは次に行う。
  版上げは無い。

## [0.5.10] - 2026-12-25

### English

- Moved the prototype (0.5.10, unchanged) from the local working folder
  into this public repository so it can be tried outside the author's
  home environment. The repository root is the extension root: clone,
  prepare `pusher-config.js` from `pusher-config.example.js`, and load
  the folder as an unpacked extension. The real Pusher secret is never
  tracked (`pusher-config.js` and the generated
  `participant-standalone.html` are git-ignored, and a check script
  guards against committing a non-placeholder secret). Trial history up
  to 0.5.10 is kept in `docs/development-notes.md`; the mechanism notes
  stay in `docs/mechanism.md`. No functional change and no version bump
  for the move itself.

### 日本語

- 試作（0.5.10、内容は変更なし）をローカル作業フォルダからこの公開
  リポジトリへ移し、自宅環境以外でも試せるようにした。リポジトリの
  ルートがそのまま拡張のルートで、cloneして
  `pusher-config.example.js` から `pusher-config.js` を用意し、
  フォルダをパッケージ化されていない拡張として読み込む形。Pusherの
  secret実値は追跡しない（`pusher-config.js` と生成物の
  `participant-standalone.html` はgitignore対象で、プレースホルダで
  ないsecretの混入を検査スクリプトで防ぐ）。0.5.10までの試作記録は
  `docs/development-notes.md`、仕組み資料は `docs/mechanism.md` に
  置いた。移行自体による機能変更・版上げは無い。
