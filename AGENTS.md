# AGENTS.md

Ghost-Band（Band系列）のChrome拡張試作。ホストが選んだタブを共有し、
参加者は原本に触れずポインターと注釈で示す。参加者側の言葉は
「ポインター」で「レーザー」ではない。用語は `docs/glossary.md`
に揃える（セッション画面／参加者ページ／共有画面、注釈受付、
接続申込コード／接続承認コード、セッションの保存ファイル等）。

## 構成

- リポジトリのルートが拡張のルート（`manifest.json` はルート）。
  cloneしてそのまま「パッケージ化されていない拡張機能」として
  読み込める形を保つ。`projects/app` 構成へ寄せない代わりに、
  内側はSolo系Chrome拡張の `projects/app/src` に揃える:
  拡張コードは `src/` 配下（`background/`・`content/`・
  `host/`（セッション画面）・`participant/`（参加者ページ）・
  `popup/`・`lib/`（共通））、アイコンは `icons/`。
  トップに残すのは `manifest.json`・`icons/` と、プロジェクト
  ファイル（README・CHANGELOG・LICENSE・package.json・設定類）と
  `docs/`・`scripts/`・`tools/`・`auth-worker/`・`skills/` のみ。
- 仕組み資料は `docs/mechanism.md`（図はMermaidのみ。PNGは
  二重管理になるため持たない）。試作期の開発記録
  （development-notes）は2026-12-26に削除済み。現仕様として
  必要な情報は mechanism と本ファイルに厳選して残してある。
- 認証エンドポイントは `auth-worker/`（Cloudflare Workers +
  Durable Objects、設計書は `docs/auth-endpoint-design.md`）。
  クライアント切替済み（0.6.0）: secretはエンドポイント側だけにあり、
  クライアントは公開設定 `src/lib/ghost-band-config.js` のみを持つ。
- 参加者ページの公開URLは
  <https://masanori-satake.github.io/Ghost-Band/>
  （このリポジトリのGitHub Pages。単一HTMLを生成して
  `.github/workflows/deploy-pages.yml` で公開する。
  旧URL meeting-pointer/ は新URLへの案内に置き換え済み）。

## 画面・意匠

- Material Design 3を土台とする。ポップアップ・セッション画面は
  明るい面、参加者ページは共有画面を見やすくする暗い面。
  主アクションはfilled、副次はtonal、弱い操作はoutlined。
  取り消せない操作はエラー色outlinedで主アクションから離す。
- アイコンはバンドのロゴマーク（大文字Gと小文字bの合字）。
  シリーズ色を借りない独立意匠（黄地・黒の記号）。マスターは
  `icons/icon.svg`。
- ボタンアイコンはMaterial Symbolsを `src/lib/material-icons.js` に
  埋め込み、単一HTMLでもオフライン表示できる形を保つ。
  意味はツールチップと読み上げ名で届ける。
- 説明は常時表示せずツールチップ／ⓘ／折りたたみへ。状態は
  一行で示し、「次にすること」帯は置かない（2026-12-27決定）。押せない理由はツールチップで示す。
  続けて押すボタンは近く、危険な操作は離す。標的44px。
  状態変化でレイアウトをずらさない。

## secret

- クライアントにsecretは無い。公開設定は `src/lib/ghost-band-config.js`
  （app key・cluster・エンドポイントURL・参加者ページURL）で、
  追跡してよい。旧 `pusher-config.js` と生成物
  `src/participant/participant-standalone.html` はgitignore対象のまま。
- secret実値をコミット・出力・記録しない。
  `scripts/check_no_secret.py` が混入を検査する。
  `auth-worker/.dev.vars` も追跡禁止（見本は `.dev.vars.example`）。

## 版と確認

- 版は `manifest.json`・`package.json`・READMEバッヂで揃える
  （`npm run update-version -- <X.Y.Z>`、`scripts/check_version.py`）。
- 拡張の動作が変わる変更では版を上げる。
- 単体テストは `npm test`。E2Eは `tools/`（puppeteer-coreと
  拡張を読み込めるChromiumが必要。各ファイル冒頭を参照）。
  `tools/host-participant-e2e.js` は疑似ホスト・参加者で
  共有〜認証遷移〜セッション終了を通す。CIの `e2e.yml` では
  host-participant・archive・layout-check・functional が回る
  （必須チェックではない。本人の決定で、機能追加による
  デグレードが懸念される当面は必要に応じてこちらで実行する）。
- 画面変更時は `tools/ui-audit.js`（標的サイズ・表示文字数等）と
  `tools/layout-check.js`（状態変化で位置・高さが不変か）で測る。
- 参加者ページは main へのマージで `deploy-pages.yml` が単一HTMLを
  生成して自動公開する。マージ後に公開URLで反映を確認する。
  手動で出し直す場合は同ワークフローの workflow_dispatch（main
  限定）。旧URL側へ手で置き直す手順は移行前のもので、使わない。
