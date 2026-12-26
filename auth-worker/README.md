# Ghost-Band 認証エンドポイント

Pusher の secret をブラウザ側に置かないための、認証だけを行う
小さなエンドポイント。Cloudflare Workers + Durable Objects で動く。
設計の正本は [../docs/auth-endpoint-design.md](../docs/auth-endpoint-design.md)。

仕事は4つだけ。

- 会議（受付）の登録と参加コード発行
- 参加コードの検証（総当たり対策の試行制限付き）
- Pusher プライベートチャネルの認証署名発行
- コード再発行と受付終了

画面・注釈・WebRTC の中身はここを通らない。

## API

| 操作 | エンドポイント | 認証 |
| --- | --- | --- |
| 会議の登録 | `POST /v1/meetings` | なし（レート制限のみ） |
| コード再発行 | `POST /v1/meetings/{meetingId}/reissue` | ホストトークン |
| 受付終了 | `POST /v1/meetings/{meetingId}/close` | ホストトークン |
| 参加コードの検証 | `POST /v1/join` | コード |
| Pusher チャネル認証 | `POST /v1/pusher/auth` | ホスト／参加者トークン |

上限値（同時会議50件、参加者32人/コード、失敗試行のロック等）は
`src/limits.js` に集約してある。

## テスト

外部依存なしで Node の標準テストが回る。

```bash
cd auth-worker
npm test
```

## デプロイ手順

Cloudflare アカウントの用意と secret 登録は運用者の手番。
secret 実値をリポジトリやチャットへ書かないこと。

1. [Cloudflare](https://dash.cloudflare.com/sign-up) でアカウントを作る
   （既存アカウントでもよい）。無料プランで足りる。
2. アカウントのサブドメインを決める。Worker の URL は
   `https://ghost-band-auth.<アカウントのサブドメイン>.workers.dev`
   になる。サブドメインは後から変えにくいので、製品名か
   自分の名前が分かるものにする。初回デプロイ時に
   ダッシュボードの Workers & Pages から設定できる。
3. ローカルに [wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/)
   を入れ、`wrangler login` でブラウザ認証する。
4. secret を3つ登録する。値はプロンプトへ貼る形で、
   コマンドライン引数には書かない。

   ```bash
   cd auth-worker
   wrangler secret put PUSHER_KEY
   wrangler secret put PUSHER_SECRET
   wrangler secret put CODE_PEPPER
   ```

   `PUSHER_KEY` と `PUSHER_SECRET` は Pusher ダッシュボードの
   アプリ設定にある値。`CODE_PEPPER` は secret とは別に
   新しく作るランダムな文字列（パスワードマネージャー等で生成）。
5. `wrangler deploy` で公開する。表示された `workers.dev` の URL を控える。
6. 動作確認: 会議登録が返ることを確かめる。

   ```bash
   curl -s -X POST https://ghost-band-auth.<サブドメイン>.workers.dev/v1/meetings
   ```

   `meetingId`、`code`、`hostToken`、`channel`、`expiresAt` が
   返れば疎通している。この確認で作った会議は10分で失効する。
7. クライアント側は `src/lib/ghost-band-config.js` の `authEndpoint` が
   このURLを指す形で切替済み（0.6.0）。

## 旧secretの再発行（ローテーション）

設計書 §7.5 の段階4。旧クライアント（0.5.x）と旧参加者ページに
入っていた旧Pusher secretを無効化する。順序が大事で、最後に行う。

前提: 新クライアント（0.6.0以降）と新参加者ページ
（<https://masanori-satake.github.io/Ghost-Band/>）が配布済みで、
実機で参加できることを確認済みであること。会議中でない時に
行うこと。再発行から新しいsecretの登録が反映されるまでの
数分間は、新規参加が署名不一致でできない。

1. Pusherダッシュボードで対象アプリ（`meeting-pointer`）を開き、
   App Keys の secret を再発行（regenerate）する。
   **この瞬間に旧secretは無効になり、旧クライアント0.5.xと
   旧参加者ページでは参加できなくなる。**
   新しい認証情報セット（keyとsecretの組）の追加ではない。
   組を追加した場合はkeyも変わるため、クライアントと
   `PUSHER_KEY` の両方を新しいkeyへ切り替えない限り
   署名が合わない。再発行の前後で、ダッシュボードのkeyが
   `src/lib/ghost-band-config.js` の `pusherKey` と一致していることを
   確かめる（keyは公開値なので見比べてよい）。
2. 新しいsecretをエンドポイントへ登録する。値はプロンプトへ
   貼る形で、コマンドライン引数・リポジトリ・チャットには書かない。

   ```bash
   cd auth-worker
   wrangler secret put PUSHER_SECRET
   ```

3. `wrangler secret put` 自体が新しい版として反映されるため、
   再デプロイは不要。`wrangler deploy` を実行すると、手元の
   `auth-worker/` にある未デプロイのコード変更も同時に出て
   しまうので、ローテーションだけの場合は実行しない。

4. 動作確認: 会議登録が返り、新クライアントで参加できることを
   確かめる。

   ```bash
   curl -s -X POST https://ghost-band-auth.masanori-satake.workers.dev/v1/meetings
   ```

5. 旧secretで購読できないこと（旧クライアントで参加できない
   こと）を確認する。これで公開済みの旧secretは無力化される。

`PUSHER_KEY`（app key）と `CODE_PEPPER` は変更しない。

例外として、secretの再発行ではなく新しい認証情報セット
（keyとsecretの組）を作成した場合は、keyも変わるため、
次の3点をすべて新しいkeyへ揃える。1つでも旧keyのままだと
`Invalid signature` になる。

1. クライアント: `src/lib/ghost-band-config.js` の `pusherKey` を
   新しいkeyへ差し替え、版上げして配布し直す
   （参加者ページはPagesへ再公開される）。
2. エンドポイント: 新しいkeyを登録する。keyは公開値だが、
   設定としてsecret側に置いている。

   ```bash
   cd auth-worker
   wrangler secret put PUSHER_KEY
   ```

3. 新しいsecretが登録済みであること
   （`wrangler secret put PUSHER_SECRET`）を確かめる。

新しいkeyで参加できることを確認できたら、旧keyの認証情報
セットは削除してよい。削除すると旧keyでは接続も署名も
できなくなるため、旧keyを使う旧クライアントは参加できなく
なる（旧secretの無力化という目的には合う）。確認前に削除
すると、切り戻し先が無くなるので順序を守る。

### 再発行後に `Invalid signature` になる場合

参加者側で `Invalid signature: Expected HMAC SHA256 hex digest
of ...` になる場合、エンドポイントが署名に使っているsecretが、
クライアントのkeyと対になるPusher側secretと食い違っている。
会議登録・コード検証・署名取得が返ることとは別問題で、
署名の正しさはPusherへ購読して初めて分かる。順に確かめる。

1. Pusherダッシュボードのkeyが `src/lib/ghost-band-config.js` の
   `pusherKey` と一致するか。違う場合は、新しい認証情報セットを
   作っている。元の組のsecretを再発行するか、key側を
   クライアントと `PUSHER_KEY` の両方で切り替える。
2. `auth-worker` フォルダで `wrangler secret list` を実行し、
   対象Worker（`ghost-band-auth`）に `PUSHER_SECRET` があるか。
   別フォルダ・別Workerへ登録すると、このWorkerには旧secretが
   残り、同じ症状になる。
3. ダッシュボードで、そのkeyと対のsecretをコピーし直して
   `wrangler secret put PUSHER_SECRET` を再実行する。
   貼り付け時に前後の空白や改行、古い値を貼っていないか確かめる。
   `wrangler secret put` は登録時点で新しい版として反映されるため、
   その後の `wrangler deploy` で旧値に戻ることはない
   （`wrangler.toml` にsecretの既定値は無い）。
4. 新しい受付を開いて参加し直す。失敗した参加者ページは
   再読み込みしてから試す。

## ローカル開発

```bash
cd auth-worker
cp .dev.vars.example .dev.vars
# .dev.vars の値をテスト用ダミーへ書き換える
wrangler dev
```

`.dev.vars` は gitignore 対象で、secret 検査スクリプトも
追跡を禁止している。

## ログとプライバシー

残すのは時刻・操作種別・結果・会議IDハッシュ先頭・
日替わり salt の IP ハッシュ先頭だけ。参加コード平文、
トークン、会議の中身は保存もログもしない。
コード平文は検証の瞬間だけ通過する点は設計書 §5.3 のとおり。
