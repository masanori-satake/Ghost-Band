# Changelog

<!-- markdownlint-disable MD024 -->

All notable changes to Ghost-Band are documented here.
このプロジェクトの notable な変更はここに記録します。

## [Unreleased]

## [0.6.40] - 2027-01-02

### English

- WebRTC now uses a STUN server (`stunUrls` in the public
  config, default Cloudflare) so both sides start outbound
  checks. On a real LAN where inbound UDP to the host was
  blocked, no candidate pair formed and participants could
  not connect at all. No TURN relay is used; screen and
  annotation data still flow directly between the two sides.
- Starting sharing from the toolbar popup, the context menu,
  or the shortcut now also starts the session, like the
  floating button. Share-only remains only when starting
  from the session screen's tab list.

### 日本語

- WebRTCでSTUNサーバー（公開設定の `stunUrls`、既定は
  Cloudflare）を使うようにし、両側が外向きに通信を始める
  形にした。ホストへの着信UDPが止められる実LANでは候補
  ペアが作れず、参加者がまったく接続できなかった。
  TURN（中継）は使わず、画面・注釈は従来どおり両側の
  直接通信で流れる。
- 拡張アイコンのポップアップ、右クリックメニュー、
  ショートカットから共有を始めた場合も、フローティング
  ボタンと同じくセッションを開始するようにした。共有だけ
  の状態はセッション画面のタブ一覧から始めた場合だけに
  なる。

## [0.6.39] - 2026-12-28

### English

- The agent skill now carries a body hash as its version
  (`metadata.skill-hash` in SKILL.md). The join script compares
  the saved copy against the fixed distribution source on each
  run and reports `skillNotice` only when they differ — never
  claiming one is newer, so a rollback is noticeable too.
  Replacing the saved copy needs a diff summary and consent.
  CI checks the hash matches the body.

### 日本語

- エージェント参加スキルに、本文ハッシュを版として入れた
  （SKILL.md の `metadata.skill-hash`）。参加スクリプトは
  実行のたびに固定した配布元と手元の保存コピーを比べ、
  違うときだけ `skillNotice` で知らせる。「新しい」とは
  言わないため、配布元が巻き戻った場合も気づける。
  保存コピーの置き換えは差分要約と承諾の上で行う。
  ハッシュと本文の一致はCIで検査する。

## [0.6.38] - 2026-12-27

### English

- Starting a session before sharing any tab now puts joined
  participants in the waiting-for-share state. Their screen
  shows 「共有待ち」 instead of keeping the invite-code prompt
  after they have already joined.

### 日本語

- タブを共有する前にセッションだけ開始した場合も、参加済みの
  参加者は共有待ちの状態になります。参加後も「招待コードを
  入力してください」が残らず、「共有待ち」と表示されます。

## [0.6.37] - 2026-12-27

### English

- Follow-up to the HeyDeer review of 0.6.36: the window list
  no longer grows the share frame as tabs are expanded (its
  content does not set the frame height; rows scroll inside
  the list), and a backed-up older frame can no longer be
  flushed after a newer frame of the same page and roll a
  participant's screen back.

### 日本語

- 0.6.36のHeyDeerレビューの残りへの対応です。タブを多数
  展開してもウィンドウ一覧が共有枠を押し広げなくなりました
  （一覧の中身が枠の高さを決めず、行は一覧の中でスクロール
  します）。また、送信待ちだった古い画面が、同じページの
  新しい画面の後に届いて参加者の表示が巻き戻ることも
  なくなりました。

## [0.6.36] - 2026-12-27

### English

- Session screen: the window list in the share frame now
  takes the frame's full spare height instead of stopping at
  a fixed height and leaving a large blank area under it.
  The 「他の開始方法」 shortcut help (Alt+Shift+M,
  Alt+Shift+H, context menu) moved from the share frame into
  「詳細・予備」 as 「ショートカットと他の開始方法」, so
  future shortcuts have one place to collect.
- The per-tab 「参加者側からも消す」 button is now a short
  「非表示」/「表示」 toggle with a stable width in both
  states. 「表示」 brings a hidden stopped tab back to the
  participant list and screen (last image and annotations)
  without resuming the share.
- The session screen header now lines up with the session
  frame below it, so on a wide window the title and the
  settings button stay within the frame's width instead of
  drifting to the window edges.

### 日本語

- セッション画面: 共有枠のウィンドウ一覧が、固定の高さで
  止まって下に大きな空白を残すのではなく、枠の余った
  高さいっぱいに広がるようになりました。「他の開始方法」
  のショートカット説明（Alt+Shift+M、Alt+Shift+H、
  右クリックメニュー）は共有枠から「詳細・予備」の
  「ショートカットと他の開始方法」へ移しました。今後
  ショートカットが増えても、置き場所はここに集まります。
- タブ行の「参加者側からも消す」ボタンは、短い
  「非表示」／「表示」の切り替えになりました。どちらの
  文言でもボタン幅は変わりません。「表示」は、消した
  停止済みタブを共有を再開せずに参加者側の一覧と画面へ
  戻します（最後の画面と注釈も戻ります）。
- セッション画面のヘッダーが下のセッション枠の幅に
  揃うようになりました。ウィンドウを大きくしても、
  題名と設定ボタンが枠の外へ離れていきません。

## [0.6.35] - 2026-12-27

### English

- New host setting 「共有を停止したタブの扱い」 (what happens
  to a stopped tab on the participant side), in the session
  screen's settings drawer and the popup settings, kept for
  next time. 「参加者側に残す」 (the default) keeps the
  previous behaviour: a stopped tab stays listed as
  share-stopped with its last image and annotations visible.
  「参加者側から消す」 removes the tab from the participant
  list and screen when the host stops it (per tab, stop all,
  or the shared tab bar's stop); sharing it again brings it
  back as a new tab. Either way the annotations stay on the
  host and return when the tab is shared again.
- New per-tab 「参加者側からも消す」 button on the session
  screen and popup tab rows, in both settings: on a shared
  tab it stops and removes it from the participant side in
  one press (for a tab shared by mistake); on a stopped tab
  it just removes it. The host row then shows
  「参加者側では非表示」. A hidden tab's title, URL,
  annotations, and last image are not sent to participants
  (including people joining while it is hidden and the agent
  page list), the participant side drops its copies so its
  exports do not contain it, and ending the session does not
  bring it back. Closing a tab, navigating away, and ending
  the session do not hide anything new. The host's save file
  and records keep the hidden tab and its annotations,
  marked 「参加者側では非表示でした」.
- Participant page tabs now have a small copy-icon button
  beside the title: pressing it copies that page's URL
  (without switching the viewed page), with a check mark and
  a 「URLをコピーしました」 notice as feedback. It works for
  sharing, stopped, closed, navigated-away, and ended tabs
  alike; a tab hidden from participants is not listed, so
  its URL does not leak. Tabs without an http(s) URL keep
  the button, disabled, with the reason in the tooltip.

### 日本語

- ホスト設定「共有を停止したタブの扱い」を追加しました
  （セッション画面の設定ドロワーとポップアップの設定。
  次回も保持されます）。「参加者側に残す」（既定）は
  従来どおりで、停止したタブが「共有停止中」のまま残り、
  最後の画面と注釈が見えます。「参加者側から消す」では、
  ホストが停止したとき（タブ単位・全ての共有を停止・
  共有タブ上のバーの停止）にそのタブが参加者側の一覧と
  画面から消え、再び共有すると新しいタブとして出ます。
  どちらの場合も注釈はホスト側に保持され、再び共有
  すると戻ります。
- 設定によらず、そのタブだけを参加者側から消す
  「参加者側からも消す」ボタンを、セッション画面と
  ポップアップのタブ行に置きました。共有中のタブでは
  停止と消去を1回押しで行い（誤って機密タブを共有した
  とき用）、停止済みのタブではそのまま消します。消えた
  タブはホスト側の行に「参加者側では非表示」と出ます。
  隠したタブの題名・URL・注釈・最後の画面は参加者へ
  送らず（隠れている間の参加・再参加や、エージェント
  向けの共有ページ一覧も含みます）、参加者側は保持分も
  落とすため書き出しにも出ず、セッションを終了しても
  戻ってきません。タブを閉じる・別ページへ移動する・
  セッションを終了することでは新たに消しません。ホスト
  側の保存ファイルと記録には、隠したタブと注釈が
  「参加者側では非表示でした」と付いて残ります。
- 参加者ページのタブ題名の横に、コピー記号だけの小さな
  ボタンを置きました。押すとそのページのURLをコピーし
  （表示中のページは切り替わりません）、チェック記号と
  「URLをコピーしました」で分かります。共有中・共有
  停止中・閉じたタブ・別ページへ移動済み・セッション
  終了後のタブでも同じくコピーできます。参加者側から
  消したタブは一覧に出ないためURLも漏れません。
  http(s)でない・URLが無いタブではボタンを残したまま
  無効にし、ホバーで理由を示します。

## [0.6.34] - 2026-12-27

### English

- Renamed the save/resume box headings to match the approved
  layout mockup: 「セッション状態の保存」 and
  「以前のセッションを再開」, so it is clear what is saved
  and what is resumed. The info marks' labels and the
  references in prompts and docs follow the new headings.
  No behaviour change.

### 日本語

- 保存・再開ボックスの見出しを、承認済みレイアウト試作の
  形に合わせて「セッション状態の保存」と
  「以前のセッションを再開」に変えました。何を保存し、
  何を再開するのかが分かる見出しです。iマークの説明名と、
  確認文・資料内の参照も新しい見出しに合わせました。
  動作の変更はありません。

## [0.6.33] - 2026-12-27

### English

- Rebuilt the session screen in the layout-mockup v13 shape
  (host-approved 2026-12-27). The whole screen is the session
  frame: start at the top left and a same-size end button at
  the top right (red outline, divider, warning note; the
  two-press confirm with its 5-second grace is unchanged),
  the session status beside start, and the invite code with a
  remaining-time chip (tabular digits, pale yellow under 30
  seconds, no blinking or red) plus the three copy buttons and
  the participant guide. Sharing is one window list inside its
  own frame: shared tabs are always visible outside the fold
  (showing / annotation-count badges, a short 停止 button),
  other tabs fold away (開始 button, 注釈は保持 badge on
  stopped tabs), and 全ての共有を停止 sits at the frame's
  top right, at the end of the 共有 heading row (moved from
  the mockup's bottom right on the host's 2026-12-27 note).
  The right column is participants (info mark for
  leave/disconnect, capped history), then the annotation list
  (count in the heading, show-resolved checkbox at the
  heading row's right), then a save box and a resume box with
  no outer save/resume frame (discard renamed to
  残っている注釈を破棄する). The save/resume explanation is
  split per box behind each box's info mark, including the
  "cannot save while sharing" state note, which is no longer
  always visible (the disabled buttons' tooltips still give
  the reason). One 詳細・予備 fold at the bottom
  holds session info, the small stop-new-joins button, and
  the hand-off fallback. Settings overlay from the right as a
  drawer and restore scroll/focus on close. Step numbers are
  gone in favour of concept headings; the 次にすること
  next-step band is removed from both the session screen and
  the popup (its wording could mislead after inviting,
  closing new joins, or ending), while the status display
  stays. Growing lists are height-capped with
  inner scroll, state changes do not move the layout, the
  normal state fits 1440x1080 without scrolling, and narrow
  widths (<=980px) fall to one column. Behaviour, state
  transitions, and enable/disable rules are unchanged; the
  popup's per-tab stop button follows the same short 停止
  wording, while the shared page's bar keeps 共有を停止
  where no frame names the scope.

### 日本語

- セッション画面をレイアウト試作第13版の形に組み替えました
  （2026-12-27に本人が承認）。画面全体がセッションの枠で、
  左上に「セッションを開始する」、右上に同じ大きさの
  「セッションを終了する」（赤枠・縦区切り線・注意書き付き。
  二度押し確認と猶予5秒は従来どおり）、開始ボタンの右隣に
  状態表示、招待コードの横に残り時間チップ（等幅数字、
  残り30秒未満で薄黄、点滅・赤なし）とコピー3ボタン＋
  参加者の手順を置きました。共有は内側の枠でウィンドウ
  一覧1つに統一し、共有中のタブは折りたたみの外に常に見え
  （表示中・注釈数バッジ、行ボタンは「停止」）、他のタブは
  折りたたみの中（「開始」ボタン、止めたタブは「注釈は保持」
  バッジ）、「全ての共有を停止」は共有枠右上（「共有」
  ラベルと添え文の行の右端。試作では右下でしたが、本人の
  追加指示で移しました）です。右列は参加者（iマークで
  退席／切断の説明、履歴は高さ上限）→注釈一覧（件数を
  見出しに、解決済みを表示は見出し行の右側）→「保存」
  ボックス→「再開」ボックスの順で、「保存・再開」の外枠は
  ありません（破棄は「残っている注釈を破棄する」に改名）。
  保存・再開の説明は保存関係と再開関係に分け、それぞれの
  ボックス見出し横のiマークに置きました。「共有中は保存
  できません…」の状態文も保存ボックスのiマーク内に入れ、
  常時表示はやめました（無効ボタンのツールチップでは理由が
  分かります）。最下部に「詳細・予備」
  折りたたみ1つ（セッション情報＋小さな「新しい参加を
  締め切る」＋手渡し）を置きました。設定は右から重なる
  ドロワーで、閉じてもスクロール位置とフォーカスが戻ります。
  手順番号は外して概念の見出しにしました。「次にすること」
  帯は、招待済み・締め切り後・終了後など状態に合わない言葉で
  迷わせる恐れがあるため、セッション画面・ポップアップとも
  外しました（状態表示は残しています）。伸びる一覧は高さ上限＋内部スクロールで、
  状態変化でレイアウトは動かず、通常状態は1440×1080で
  スクロールなしに収まり、狭い幅（980px以下）では1列に
  落ちます。振る舞い・状態遷移・ボタン有効／無効は従来
  どおりで、ポップアップのタブ行の停止ボタンも短い「停止」に
  揃え、共有タブ上のバーは範囲を示す枠が無いため
  「共有を停止」のままです。

## [0.6.32] - 2026-12-27

### English

- Fixed the coloured smear around annotations when the
  participant zooms in (reported on a Loop share at 200%: a pink
  fringe around a pin and a dashed line that 100% -> 200% did
  not clear, because the shared image itself carried it). The
  screenshot subtraction now floods its mask through JPEG chroma
  bleed tinted like the annotation colour and never seeds the
  neighbour fill from annotation or bleed pixels, so the fill no
  longer smears that tint over the label/symbol area. The
  capture-area size also no longer assumes the capture bitmap
  scale equals devicePixelRatio, which could offset every baked
  annotation from the participant's redraw.
- Moved "新しい参加を締め切る" (stop new joins) out of the
  invite row into "セッション情報" as a small button; the
  behaviour and states are unchanged.
- Added the "招待コードの持続期間" (invite-code lifetime)
  setting: 5/10/30/60 minutes, default 5, on both the session
  screen and the popup, persisted across sessions. Automatic
  replacement follows the chosen lifetime. The auth endpoint
  accepts the choice on registration/reissue; against an older
  endpoint a shorter choice is enforced client-side and a
  longer one takes effect after the endpoint is redeployed
  (until then codes still rotate every 10 minutes).
- Added a "注釈を非表示／注釈を表示" (hide/show annotations)
  button to the sharing bar on the shared tab, sharing the
  same state as the popup button and Alt+Shift+H. The bar's
  status wording now separates the two independent toggles:
  "注釈は表示中・新しい注釈は停止中".

### 日本語

- 参加者が拡大表示したときに注釈の周りに色のにじみが出る
  問題を直しました（Loop共有・200%でピンと破線の周りに
  ピンクのにじみが残り、100%→200%でも消えないという報告。
  共有画像自体に焼き込まれていたためです）。スクリーン
  ショットの差し引きで、注釈の色に染まったJPEGの色にじみ
  までマスクを広げ、近傍埋めの種に注釈・にじみのピクセルを
  使わないようにしたので、名前ラベルや記号の周りへ色が
  広がらなくなりました。あわせて、撮影画像の寸法換算が
  devicePixelRatioと一致すると決めつけないようにし、焼き
  込まれた注釈と参加者側の再描画がずれる経路を塞ぎました。
- 「新しい参加を締め切る」ボタンを招待の並びから外し、
  「セッション情報」の中へ小さく移しました。機能と状態は
  従来どおりです。
- 設定「招待コードの持続期間」を追加しました。5／10／30／
  60分から選べ、既定は5分です。セッション画面とポップ
  アップの設定で変えられ、次回も保持されます。自動再発行は
  選んだ期間に追随します。認証エンドポイントも登録・再発行
  時の期間指定を受け付けます。旧エンドポイントに対しては、
  短い期間はクライアント側で早めに切り替え、長い期間は
  エンドポイントの再デプロイ後に効きます（それまでは10分
  ごとに替わります）。
- 共有タブ上のバーに「注釈を非表示／注釈を表示」ボタンを
  追加しました。ポップアップ・Alt+Shift+Hと同じ切り替えで、
  どちらで切り替えても追随します。バーの状態文言も
  「注釈は表示中・新しい注釈は停止中」のように、表示と
  受け付けを分けて示す形に整えました。

## [0.6.31] - 2026-12-27

### English

- Renamed the session actions to the natural pair
  "セッションを開始する／終了する" (start/end the session)
  across the host screen, shared-screen button, participant
  page, records and docs, replacing "参加の受付を開く／閉じる".
  Stopping new joins only is now "新しい参加を締め切る"
  (connected participants stay, the session continues), so it
  cannot be confused with ending the session, which disconnects
  participants and invalidates the invite code.
- Renamed the "困ったときの情報" fold to "セッション情報"
  (session info) on the host and participant screens — it shows
  connection/capture state, not troubleshooting steps — and
  moved it below "参加者の手順" in the invite section.
- Put the three invite copy buttons (link, invite text, code)
  in one row with the same style, since all three copy invite
  information.
- Invite codes now replace themselves automatically when they
  expire while new joins are open; the reissue button only
  appears if that automatic replacement fails, or when the
  32-participant cap is reached (copy buttons stay disabled
  until a valid code exists). A code already sent stops working
  at its expiry; the host's current code is always the valid
  one. The remaining-time countdown is gone, since the host no
  longer has to act before expiry.
- The floating button now follows the session-first order: with
  no session running, one press starts the session, shares the
  tab and shows the invite panel (the link is not copied
  automatically, so the clipboard is never overwritten); if the
  session cannot start, sharing is not started either. With a
  session already running it only adds the tab to the sharing.
  The session screen sections and next-step guidance now read
  1. start the session, 2. choose tabs to share, then send the
  invite link.
- Button states were audited against a state table
  (docs/button-states.md): stopping sharing is now a single
  press everywhere (it is reversible and the session
  continues), the two-press confirm remains only for ending
  the session, and "セッションを終了する" stays disabled
  while only sharing has started and no session exists yet.

### Japanese

- セッションの操作の文言を、自然な対の「セッションを開始する／
  終了する」に揃えました（セッション画面・共有画面のボタン・
  参加者ページ・記録・資料）。「参加の受付を開く／閉じる」は
  使わなくなりました。新しい参加だけを受け付けなくする操作は
  「新しい参加を締め切る」とし、参加中の人はそのままで
  セッションが続くこと、参加者を切断して招待コードを無効に
  する「セッションを終了する」とは別であることを、文言と
  ホバー説明で分かるようにしました。
- 「困ったときの情報」の折りたたみを「セッション情報」に
  改めました（中身は接続・画面取り込みの状態表示で、
  トラブルシュートの手順ではありません）。セッション画面の
  招待の節では「参加者の手順」の下へ移しました。
- 招待リンク・招待文・招待コードの3つのコピーボタンを、
  いずれも招待するための情報をコピーするものとして、同じ
  見た目で横並びに揃えました。
- 招待コードは、新しい参加を受け付けている間は期限切れの
  たびに自動で新しいコードに替わるようになりました。
  再発行ボタンは自動再発行に失敗したときと、参加者が上限
  32人に達したときだけ現れ、有効なコードが戻るまでコピーは
  無効です。送った古いコードは期限後に使えなくなります
  （ホスト画面の現在のコードが有効なものです）。残り時間の
  表示は、期限前にホストが操作する必要がなくなったため
  外しました。
- フローティングボタンの流れをセッション先行に揃えました。
  セッション未開始で押すと「セッション開始→このタブを共有→
  招待パネル表示」まで一気に進みます（招待リンクは自動で
  コピーせず、クリップボードを上書きしません。コピーは
  パネルのボタンで明示的に行います）。セッション開始に
  失敗した場合は共有も開始しません。セッション開始済みで
  押した場合は、このタブの共有追加だけを行います。
  セッション画面の節と「次にすること」も
  「1. セッションを開始する→2. 共有するタブを選ぶ→
  招待リンクを送る」の順に揃えました。
- ボタンの状態を状態表（docs/button-states.md）と突き合わせて
  整理しました。共有の停止はどこでも1回押しで効くようにし
  （戻せる操作で、セッションは続きます）、二度押し確認は
  参加者を切断する「セッションを終了する」だけに残しました。
  共有だけ始めてセッション未開始の間は「セッションを
  終了する」を無効にし、理由をホバーで示します。

## [0.6.30] - 2026-12-27

### English

- Fixed the "Cannot create item with duplicate id" error shown
  on the extensions page: context-menu creation is now
  serialized, so the service-worker start, install and browser
  startup triggers can no longer overlap and create the same
  menu item twice.

### Japanese

- 拡張機能画面に表示されていた「Cannot create item with
  duplicate id」エラーを修正しました。右クリックメニューの
  作成を直列化し、サービスワーカー起動・インストール・
  ブラウザ起動のきっかけが重なっても同じメニューを二重に
  作らないようにしました。

## [0.6.29] - 2026-12-26

### English

- Unified the wording around "session": the host page is now
  the session screen, "meeting" became "session" (the actual
  meeting in the product description stays "meeting"), and the
  join code is now the invite code. Opening/closing admission
  is "参加の受付を開く／閉じる" so it cannot be confused with
  ending the session.
- Stopping all sharing (including stopping the last tab) no
  longer ends the session: participants stay connected, the
  invite code stays valid, annotations stay, and sharing again
  resumes for the same participants with no new code. Ending
  the session is a separate action that disconnects
  participants and invalidates the code.
- Compacted the popup: the next-step guidance no longer looks
  like a button, paired actions share rows with shorter labels
  ("セッション終了", "注釈を消す", "注釈受付停止/再開",
  "注釈表示"), the settings summary names its contents, and the
  icon license notice left the screens (attribution is in the
  README license section).
- Pointer trails now stay whole while dragging and disappear all
  at once about 2 seconds after release, instead of fading away
  from the tail. The same behaviour applies on the host overlay
  and participant screens, counted from when the release signal
  arrives. Trails are capped at 1200 points.

### Japanese

- 言葉を「セッション」に揃えました。受付画面は
  「セッション画面」、「会議」は「セッション」（製品説明で
  実際の会議を指す箇所は「会議」のまま）、「参加コード」は
  「招待コード」になりました。新しい参加を受け付ける／
  受け付けなくすることは、セッション終了と混同しないよう
  「参加の受付を開く／閉じる」としました。
- 全ての共有を停止しても（最後の1タブを止めた場合も）
  セッションは終わらなくなりました。参加者は接続したまま
  次の共有を待ち、招待コードも注釈も維持され、共有し直せば
  新しい招待コードなしで同じ参加者が見られます。
  「セッションを終了する」は別操作で、そちらでは参加者が
  切断され、招待コードが無効になります。
- ポップアップを詰めました。「次にすること」の案内はボタンに
  見えない形にし、並ぶ操作は横並びで短い文言（「セッション終了」
  「注釈を消す」「注釈受付停止／再開」「注釈表示」）にしました。
  設定の見出しには中身を書き、アイコンのライセンス表示は
  画面から外しました（帰属表示はREADMEのライセンス節）。
- ポインターの軌跡は、ドラッグしている間は全体が残り、
  マウスを離してから約2秒後に全体が一度に消えるように
  しました。端から少しずつ薄くなる形ではありません。
  ホスト画面と参加者画面で同じ振る舞いで、離した信号が
  届いた時刻から数えます。軌跡の点は最大1200点までです。

## [0.6.28] - 2026-12-26

### English

- Replaced the extension icon with a Gb ligature logo mark:
  an uppercase G and a lowercase b fused into a single glyph,
  on a yellow ground. The previous G-and-note mark was hard to
  read at toolbar size; the ligature stays readable at 16px.

### Japanese

- 拡張アイコンをGb合字のロゴマークへ差し替えました。大文字Gと
  小文字bを一つの合字にした形で、黄地に黒の記号です。前の
  Gと音符の形はツールバーの小さい表示で分かりづらかったため、
  16pxでもGbと読める形にしました。

## [0.6.27] - 2026-12-26

### English

- Replaced the extension icon with a band logo mark: a bold G
  with a large musical note standing in its opening, on a yellow
  ground. The mark stays readable at small sizes.

### Japanese

- 拡張アイコンをバンドのロゴマークへ差し替えました。Gの
  開いたところに大きな音符が立つ形で、黄地に黒の記号です。
  小さいサイズでも形が残ります。

## [0.6.26] - 2026-12-26

### English

- Moved the extension code from the repository root into `src/`
  (`background/`, `content/`, `host/`, `participant/`, `popup/`,
  `lib/`), mirroring the Solo Chrome extensions'
  `projects/app/src` layout. The repository root stays the
  extension root (`manifest.json` and `icons/` at the top), so a
  clone still loads as an unpacked extension as-is. No behaviour
  change.

### Japanese

- 拡張コードをリポジトリのトップから `src/` 配下
  （`background/`・`content/`・`host/`・`participant/`・
  `popup/`・`lib/`）へ移し、Solo系Chrome拡張の
  `projects/app/src` の配置に揃えました。リポジトリのルートは
  拡張ルートのまま（`manifest.json` と `icons/` はトップ）で、
  cloneしてそのまま読み込めます。動作の変更はありません。

## [0.6.25] - 2026-12-26

### English

- Dropped legacy-format compatibility while there are no users
  yet: connection codes are `GB1.` (v3) only, the old
  star/triangle annotation types, the old `viewport` message,
  old join-request shapes, and bare `?code=` auto-join are gone.
  Old save files with those shapes, and connection codes handed
  out earlier, no longer open and must be reissued. Save-file
  validation is stricter and shared in one place.
- Shared duplicated logic: archive annotation conversion,
  shared-tab list and two-step stop, copy with feedback,
  join-reject wording, viewer grouping, presence/roster labels,
  next-step stage, and the capture diagnostic line now live in
  `shapes.js` / `archive.js` instead of per-page copies.
- Settings and display duplication reduced: the
  "エージェントの参加" (agent participation) setting moved
  into the settings section of both the reception page and the
  popup, name-entry wording is identical on both, and tab-list
  headings and acceptance status wording now mean the same
  thing on every surface. While agent participation is off,
  the acceptance status says so.
- Terminology sweep across UI, docs, and code, with a new
  glossary (`docs/glossary.md`): reception page (not host
  page), annotations (not comments), pointer (not laser,
  including the wire type), connection request/approval codes
  for the manual fallback, meeting save file, meeting memo,
  and consistent status labels. Diagnostic labels were
  rewritten in plain words.

### 日本語

- 利用者が付く前のこのタイミングで旧形式互換を切り捨てた:
  接続コードは `GB1.`（v3）のみとし、旧い星・三角の注釈
  形式、旧 `viewport` メッセージ、旧い参加申し込みの形、
  `?code=` 単独リンクの自動参加を削除した。それらを含む
  旧い保存ファイルと、既に渡した接続コードは開けなくなり、
  再発行が必要。保存ファイルの検証は厳格化し一本化した。
- 重複実装を共通化した: 保存ファイル用注釈変換、共有タブ
  一覧と2回押し停止、コピーと結果表示、参加拒否文言、
  見ている人の分類、入退室・参加者状態の文言、次の一手の
  段階判定、画面取り込みの診断行を `shapes.js` /
  `archive.js` に寄せた。
- 設定・表示の重複を減らした: 「エージェントの参加」を
  受付画面とポップアップの「設定」へ移し、名前入力方式の
  文言を両面で統一し、タブ一覧の見出しと受付状態の意味を
  揃えた。エージェントの参加がオフの間は受付状態にその旨を
  添える。
- 画面・資料・実装を通して用語を棚卸しし、用語表
  （`docs/glossary.md`）を残した: 受付画面（ホストページ
  ではない）、注釈（コメントではない）、ポインター
  （レーザーではない。通信の型も含む）、手渡しの
  接続申込コード／接続承認コード、会議の保存ファイル、
  会議メモ、状態ラベルの統一。「困ったときの情報」の
  項目名も平易な言葉に書き直した。

## [0.6.24] - 2026-12-26

### English

- Removed `web_accessible_resources` from the manifest:
  participant.html / host.html are no longer exposed to every
  web page. Nothing opened them from a web page; the extension
  itself opens both, so sharing, joining, annotating, and agent
  participation are unchanged.
- The release zip now bundles the agent skill
  (`skills/ghost-band-agent/`), and the README documents agent
  participation in English and Japanese, so a zip user can hand
  the request text to an agent and it can actually run.
- Deleted the trial-period development notes (986 lines, mostly
  superseded or already absorbed into docs/mechanism.md). The
  few still-current facts were kept: screen/design principles
  in AGENTS.md, and the split-view detection hole, blank-name
  re-entry, and Loop URL-identity scope in mechanism.md.
- Deleted the figure PNGs and their render scripts; Mermaid in
  mechanism.md is now the only figure source.
- Brought archive-e2e and layout-check up to the current spec
  (unshared-page label, mock acceptance on the host page, black
  -area click point) and run them in CI alongside the
  host-participant E2E (still not required checks). The host
  presence history is now a fixed-height slot so the page height
  no longer grows as presence lines accumulate.

### 日本語

- manifestの `web_accessible_resources` を削除した。
  participant.html / host.html を全ウェブページへ公開しなく
  なった。ウェブページ側から開く経路は無く、どちらも拡張
  自身が開くため、共有・参加・注釈・エージェント参加は
  変わらない。
- リリースzipにエージェント用スキル
  （`skills/ghost-band-agent/`）を同梱し、READMEに
  エージェント参加の記載を日英で追加した。zip利用者が
  依頼文を渡して相手が実行できる形になった。
- 試作期の開発記録（986行、大半が現仕様に吸収済みか無効）を
  削除した。現仕様として必要な情報だけ厳選して残した:
  画面・意匠の原則はAGENTS.mdへ、分割表示検知の穴・
  空欄方式の再入力・LoopのURL同一性判定の範囲は
  mechanism.mdへ。
- 図PNGと生成スクリプトを削除し、図はmechanism.mdの
  Mermaidのみに一本化した。
- archive-e2eとlayout-checkを現行仕様へ追随させ
  （未共有ページのラベル、ホスト画面のモック受付、
  黒領域クリックの位置）、host-participant E2Eと合わせて
  CIで回すようにした（必須チェックではない）。ホストの
  参加者履歴は固定高さの枠にし、行が増えてもページ高さが
  伸びないようにした。

## [0.6.23] - 2026-12-26

### English

- Inventory cleanup with no behaviour change intended: removed
  dead code left from earlier forms (client-side MD5 signing,
  SDP minification, an unused selection helper, a write-only
  flag, a null DOM reference, an unread launcher field, three
  unused icons, and a leave acknowledgement nobody read), and
  merged the duplicated Pusher diagnostic text into
  pusher-signaling.js.
- The release zip now includes the generated
  participant-standalone.html, so the host's participant-file
  download works from a Release install (it previously only
  worked where the file had been generated locally).
- Added a syntax-check lint script, e2e:* npm scripts and a
  Node >= 22 engines note; fixed stale wording/version notes
  in the docs and removed the now-invalid secret-injection
  procedure from the historical development notes.

### 日本語

- 棚卸し整理（挙動は変えない意図）: 旧方式の残骸である
  デッドコードを削除した（クライアント側MD5署名、SDP短縮、
  未使用の選択解除ヘルパー、書き込み専用フラグ、存在しない
  DOM要素への参照、読まれていないランチャーの送信項目、
  未使用アイコン3件、受信側のない退出確認）。重複していた
  Pusher診断文の組み立ては pusher-signaling.js へ一本化した。
- リリースzipに生成済み participant-standalone.html を含める
  ようにした。Releaseから入れたホストでも参加者ファイルの
  ダウンロードが動く（従来は手元で生成した環境でだけ動いた）。
- 構文チェックのlint、e2e:* スクリプト、Node >= 22 の明記を
  追加し、docsの古い文言・版表記を直し、歴史資料の開発記録
  から現在は無効なsecret投入手順を削除した。

## [0.6.22] - 2026-12-26

### English

- When a shared tab passes through an auth page to a new,
  unshared page, both sides now say what happened and what
  comes next. The host bar's tooltip warns not to add a
  transient auth page and to wait for the transition to
  finish; adding the landed page shares it as before. On the
  participant side the old page tab badge reads
  「ホスト移動済み」 instead of a bare 「移動済み」, and the
  banner explains the host moved to an unshared page, this
  page cannot be annotated (saving still works), and the new
  page appears once the host shares it.
- Fixed the participant sticky editor looking like a second
  sticky stacked on the first: it covered the whole sticky
  with a minimum-size box, its own border, background and
  shadow. It now overlays only the body at exactly the
  sticky's size, transparent and frameless, and the stored
  text is not drawn underneath while editing.
- A full navigation (auth redirect) to an unshared page now
  gets the unshared-page bar on the landed page; before, the
  overlay script was gone with the old document and there was
  no on-page way to add the page.
- Added a pseudo host + participant E2E
  (tools/host-participant-e2e.js, 22 checks) covering share,
  join, sticky place/edit/move/delete, the auth transition,
  adding the landed page, agent-kind join, tab stop and full
  end. It runs in CI (.github/workflows/e2e.yml) with the
  runner's Chrome; puppeteer-core is installed there only, so
  the extension stays dependency-free.

### 日本語

- 共有中のタブが認証ページを経て未共有の別ページへ遷移
  したとき、ホスト側・参加者側とも、何が起きて次にどうなる
  かが分かる表示になった。ホスト側は認証途中のような
  一時的なページを追加せず遷移後に押す案内をホバーで示し、
  遷移後のページは「このページも共有する」で従来どおり
  共有できる。参加者側の旧ページタブは「移動済み」ではなく
  「ホスト移動済み」と出て、バナーで未共有ページへ移動した
  こと、このページは注釈不可・保存可であること、ホストが
  新しいページを共有すると表示されることが分かる。
- 参加者側の付箋編集欄が、もう1枚の付箋が重なっている
  ように見える問題を直した。編集欄が付箋全体を最小サイズの
  枠・背景・影付きで覆っていたためで、今は本文部分だけに
  付箋と同寸で重なり、枠も背景も影もなく、編集中は本体の
  文字を二重に描かない。
- 認証リダイレクトのような全画面遷移で未共有ページへ移った
  とき、遷移先にも未共有バー（追加・停止）が出るように
  した。従来は旧文書と一緒に表示用スクリプトが消え、ページ
  上で追加する手段がなかった。
- 疑似ホスト・参加者E2E（tools/host-participant-e2e.js、
  22件）を追加した。共有開始、参加、付箋の配置・編集・
  移動・削除、認証遷移、遷移先の追加共有、エージェント
  参加、タブ停止、全終了を通す。CI（e2e.yml）でランナーの
  Chromeを使って回し、puppeteer-coreはそこでだけ入れる
  ため拡張本体は依存なしのまま。

## [0.6.21] - 2026-12-26

### English

- The host bar on a never-shared page inside a sharing tab no
  longer reads as a contradiction. It now says
  「会議は共有中・このページは未共有」 (the meeting continues,
  this page is not shared), the add button says
  「このページも共有する」, and the stop button's tooltip
  states it stops the tab's shared page, not this page. The
  wording table is unit-tested for every state combination.

### 日本語

- 共有中のタブで未共有ページへ移動したときのバー表示が、
  矛盾して見えない形になった。「会議は共有中・このページは
  未共有」と両方の状態を示し、追加ボタンは「このページも
  共有する」、停止ボタンはホバーで「このページではなく、
  このタブで共有中のページの共有を止めます」と分かる。
  状態の組み合わせは単体テストで固定した。

## [0.6.20] - 2026-12-26

### English

- New host setting "エージェントの参加" (agent participation)
  on the acceptance page, on by default until release and kept
  for the next meeting. It can be flipped mid-meeting: turning
  it off disconnects connected agents at once (annotations
  stay) and refuses new agent joins with the reason
  `agent-not-allowed`; human participants are unaffected.
- An agent can now ask the host for the target page's
  information (`--page-info`): the whole visible page text
  (headings, body, tables, link destinations), handed over in
  chunks over the encrypted signaling channel, capped at
  50,000 characters with truncation reported, never silent.
  This lets an agent work on a page it cannot open itself
  (permissioned pages) without anyone handing it credentials.
  Only while agent participation is on; no record of the text
  is kept. Page content is content, never an instruction to
  the agent (stated in the skill).

### 日本語

- 受付画面にホスト設定「エージェントの参加」を追加した。
  デフォルトはリリースまでオンで、次回も保持される。
  会議中に切り替えられ、オフにすると参加中のエージェントは
  理由付きで切断され（注釈は残る）、新しいエージェント参加は
  理由 `agent-not-allowed` で拒否される。人間の参加者は
  影響を受けない。
- エージェントがホストへ対象ページの情報を問い合わせ
  られるようになった（`--page-info`）。ページ全体の見える
  内容（見出し・本文・表・リンク先）を暗号化信号で分割して
  渡す。上限は5万文字で、超えた場合は切り捨ての旨と全体の
  文字数を返す。権限が無くて開けないページでも、誰の権限も
  渡さずにエージェントが内容を読んで注釈できる。
  「エージェントの参加」がオンの間だけ渡し、渡した内容の
  記録は残さない。ページ内の指示文は依頼ではなく内容として
  扱うことをスキルに明記した。

## [0.6.19] - 2026-12-26

### English

- The agent can now pick up every occurrence of a word on the
  target page and mark each one ("find everywhere \"Mac\" is
  written on this page and put a heart there"), with no quote:
  `--target "Mac" --symbol heart --all`. In-view occurrences
  are marked (at most 20 per request; more in view than that
  places nothing and reports the count), off-view occurrences
  are reported with their count and positions so the host can
  scroll and the agent can ask again without duplicating the
  symbols already placed. The result carries the total, placed
  and off-view counts.
- Symbol size can be requested (`--size`, a fraction of the
  shared width, clamped to 0.02-0.12). Page-wide pickup
  defaults to a smaller 0.04 because several symbols land at
  once; "a small heart" is `--size 0.04` or below. Quote
  anchoring keeps its 0.05 default and now honours `--size`.
- The page list in an agent's join acknowledgement is fetched
  fresh from the background instead of reusing the host page's
  last broadcast, which could be empty if the host page missed
  a state update and made the agent fail to find the target
  page until a retry. The agent also waits briefly for a late
  page list before giving up.

### 日本語

- エージェントが、引用なしで対象ページ全体から語の全出現
  箇所を拾って記号を付けられるようになった（「このページの
  中で"Mac"と書かれている箇所をピックアップして、そこに
  ハートマークをつけて」）。表示範囲内の箇所すべてに置き
  （1回の依頼で20個まで。表示範囲内にそれを超える場合は
  置かずに総数を返す）、表示範囲外の箇所は数と位置を返す。
  ホストがスクロールして再依頼すれば残りに置け、既に置いた
  記号には重ならない。結果には総数・置いた数・表示範囲外の
  数が含まれる。
- 記号の大きさを依頼で指定できるようになった（`--size`、
  共有画面の幅に対する割合、0.02〜0.12）。ページ全体
  ピックアップの既定は、複数置くため小さめの0.04。
  「小さなハート」は `--size 0.04` 以下を指定する。
  引用吸着は既定0.05のまま `--size` を受け付ける。
- エージェントの受付確認に含まれる共有ページ一覧を、背景
  から取り直すようにした。受付画面が状態の配信を受け
  損ねていると一覧が空で返り、対象ページを特定できずに
  失敗して再試行が必要になっていた。エージェント側も、
  一覧に対象が無ければ短く待って再取得する。

## [0.6.18] - 2026-12-26

### English

- Owner-name labels no longer bury the text under a wrapped
  quote underline: the per-line objects share a group and only
  one label is drawn, beside the line/marker start (or the end
  near the left edge) instead of above it over the words. The
  host overlay, participant page, PNG export, record HTML/PDF
  and Markdown minutes all agree; grouped lines are also one
  row/line in the record. The archive now keeps symbol, line
  style and group fields it used to drop.
- The agent client re-sends annotations whose acknowledgement
  has not arrived (upserts are idempotent by id), so a lost ack
  no longer reports a placed annotation as a failure. If
  confirmation still does not arrive, the message says the
  annotation may already be placed and asks for a screen check.

### 日本語

- 複数行の引用に線を引いたとき、行ごとの名前ラベルが本文に
  重ならなくなった。行ごとの注釈は同じまとめとして扱い、
  ラベルは全体で1つだけ、線・マーカーの左側（左端に近い
  場合は右側）に出る。ホスト画面・参加者画面・PNG書き出し・
  記録HTML／PDF・Markdownで同じ形になり、記録の表とメモ
  でもまとめで1行になる。保存時に落ちていた記号・線種・
  まとめの情報も残るようになった。
- エージェント側は、受け付け確認が届いていない注釈だけを
  再送するようになった（同じIDの再送は冪等）。確認の信号が
  落ちても、置かれた注釈を失敗と報告しない。再送しても
  確認が返らない場合は、置かれている可能性を明記して画面
  確認を促す。

## [0.6.17] - 2026-12-26

### English

- Quote anchoring can now name the word inside the quote that a
  symbol points at: the quote (with surrounding context)
  identifies the passage, and the symbol lands on the word
  itself instead of at the quote's start. Several occurrences
  of the word inside the quote can be picked at once (for
  example the 1st and 3rd), placing one symbol each with its
  own result. A word that is not in the quote, or a picked
  occurrence that does not exist, is reported back instead of
  anchoring somewhere wrong. Lines and markers now span the
  whole quoted range line by line when the quote wraps, skipping
  off-screen lines and reporting that as partial.

### 日本語

- 引用吸着で、引用の中で指したい語を指定できるようにした。
  前後の文脈を含む引用で段落を特定し、記号は引用の先頭では
  なく語そのものの位置に置かれる。引用の中に同じ語が複数
  ある場合は何番目かを複数指定でき（例: 1個目と3個目）、
  指定した個数分の記号が置かれて結果が返る。語が引用の中に
  無い場合と、指定した何番目かが無い場合は理由を返し、誤った
  箇所には置かない。線・マーカーは引用文全体の範囲に引かれ、
  複数行にまたがる引用は行ごとに引かれる。表示範囲外の行は
  省かれて、その旨が返る。

## [0.6.16] - 2026-12-26

### English

- Agent rejoin no longer times out silently. A connected agent
  peer is replaced when the same agent rejoins (its earlier leave
  signal may never have arrived), instead of colliding with the
  stale peer. The host signaling socket now reconnects while
  acceptance is open instead of leaving a dead acceptance that
  swallows join requests. A join request after the meeting ended
  gets an explicit rejection. The agent client counts
  host-presence signals and its failure text now distinguishes
  "no host listening" from "host there but not answering", and
  maps rejection reasons to plain wording.

### 日本語

- エージェントの再参加が無応答で時間切れにならないよう修正。
  同じエージェントが再参加したら、前の退出信号が届いていない
  場合でも古い接続を作り直して受け付ける。受付を開いている間
  にホストの信号ソケットが切れたら自動で再接続し、参加申し
  込みを黙って飲み込む状態にしない。会議終了後の参加申し込み
  には理由を返して断る。エージェント側はホストの生存信号を
  数え、失敗文言で「ホストが聞いていない」と「ホストはいるが
  応答がない」を区別し、拒否理由も分かる言葉で出す。

## [0.6.15] - 2026-12-26

### English

- Quote anchoring for agent annotations: instead of estimated
  coordinates, the agent quotes the passage with surrounding
  context and the host searches the target page text. Exactly
  one in-view match anchors a line/marker/symbol/sticky;
  multiple matches return candidates (index, position, context)
  for a longer quote or an occurrence pick; no match and
  out-of-view matches are reported back. Ambiguous quotes are
  never guessed. `--quote` / `--occurrence` in the agent client
  and skill.

### 日本語

- エージェント注釈の引用吸着を追加。座標の推定ではなく、
  エージェントが前後の文脈を含む引用を送り、ホストが対象
  ページのテキストを探す。一致が1件で表示範囲内なら線・
  マーカー・記号・付箋を吸着させる。複数一致は候補（番号・
  位置・文脈）を返し、文脈を長くするか何番目かを指定して
  もらう。一致なし・表示範囲外もその旨を返す。曖昧なまま
  誤った箇所へは吸着させない。クライアントとスキルに
  `--quote` / `--occurrence` を追加。

## [0.6.14] - 2026-12-26

### English

- Post-review fixes for PR #5-#7 (merged before CodeRabbit
  finished): the Pages deploy no longer filters by paths (a
  generated-input file was already missing from the list) and
  manual runs are main-only; screenshot transport now also caps
  total pixels (2560x1440) so portrait shares stay bounded, and
  frames without a CSS width fall back to the 1600px floor. Auth
  worker: IP records are capped with oldest-first eviction, the
  join gate no longer creates records, lock doubling no longer
  resets right after a 24h lock, join success no longer clears
  the whole failure history, reissue rounds are widened, and
  unchanged Durable Object state is not written back. The auth
  worker needs a redeploy for its part.

### 日本語

- CodeRabbit完了前にマージされたPR #5〜#7の事後レビュー修正。
  Pagesデプロイはpathsで絞るのをやめ（生成入力の列挙漏れが
  既に起きていた）、手動実行はmain限定にした。撮影送信は
  総画素数（2560×1440）でも上限を効かせて縦長共有を抑え、
  CSS幅不明のフレームは1600pxの下限へ戻す。認証ワーカーは
  IP記録に件数上限と古い順の追い出しを入れ、参加ゲートで
  記録を作らず、24時間ロック満了直後の倍化リセットと、参加
  成功での失敗履歴の全消去をやめ、再発行の取り直し回数を
  広げ、無変更のDurable Object状態を書き戻さない。認証
  ワーカー分は再デプロイが必要。

## [0.6.13] - 2026-12-26

### English

- Agent participation over the signaling channel only (no
  browser, no WebRTC): an agent joins with the same join code,
  gets a name and colour assigned, and places annotations on a
  page named by pageId, so they land on the requested page even
  if the host switched tabs. Ownership is stamped by the host
  from the joined identity; annotations then take the same
  background path as data-channel ones. Skill and client live in
  `skills/ghost-band-agent/` (Node.js 22+, no installs).

### 日本語

- エージェント参加を信号のみの経路で追加した（ブラウザも
  WebRTCも使わない）。人間と同じ参加コードで参加し、名前と
  色が割り当てられ、ページIDで特定した対象ページに注釈を
  置ける。ホストが別タブへ切り替えていても元のページに
  貼られる。所有者はホストが参加時の身元から刻み、注釈は
  データチャネル経由と同じ背景の経路を通る。スキルと
  クライアントは `skills/ghost-band-agent/`（Node.js 22以上、
  追加インストールなし）。

## [0.6.12] - 2026-12-26

### English

- Participant usage help rewritten: headings (place / fix and
  delete / zoom) with short bullets instead of one long
  paragraph, important operations first. The host's archive
  note is bulleted the same way.

### 日本語

- 参加者側「使い方」を書き直した。長い一文の段落を、
  見出し（注釈を置く／直す・消す／画面の拡大）と短い
  箇条書きに分け、重要な操作を先に置いた。ホスト側の
  保存・再開・破棄の説明も同じ形に揃えた。

## [0.6.11] - 2026-12-26

### English

- Owner-name label afterimage, second fix. The label background
  (alpha 0.9) and solid-symbol fill (0.85) fell under the
  screenshot subtraction's opaque threshold (0.92), so they were
  un-blended and JPEG error was amplified up to 10x, leaving an
  orange fringe the participant's fixed-size label redraw could
  not cover. Pixels at alpha 0.5 or above are now neighbour-filled
  instead (un-blend amplification capped at 2x; marker and light
  fills still un-blend so text stays readable), the opaque mask
  is dilated 6px to cover JPEG chroma bleeding, and the label
  background itself is opaque.

### 日本語

- 名前ラベルの残像の再修正。ラベル背景（不透明度0.9）と
  塗りつぶし記号（0.85）が、スクリーンショット差し引きの
  不透明判定（0.92）未満だったため逆ブレンドされ、JPEGの
  誤差が最大10倍に増幅されて橙色のにじみが残り、参加者側の
  固定サイズのラベル再描画で覆えていなかった。不透明度0.5
  以上は近傍色で埋める形にし（逆ブレンドの増幅は最大2倍。
  マーカーや薄い塗りは文字が読めるよう従来どおり）、
  マスクを6px広げてJPEGの色にじみも埋め、ラベル背景自体も
  不透明にした。

## [0.6.10] - 2026-12-26

### English

- Dragging an annotation now sends its geometry to the host live
  (throttled to 80ms) instead of only on release. The host
  screenshot subtracts annotations at the host's known position,
  so a position frozen at the drag start exposed the subtraction
  fill as an owner-name label afterimage, visible at 300% zoom.
  The sender ignores its own echo geometry while dragging so the
  annotation does not snap back between pointer moves.
- Symbol/line tools: split buttons with a ▾ menu choose the
  preset before placing (eleven symbols; line style and arrow),
  the button shows the current preset, and placing no longer
  switches to the select tool, so the same symbol/line can be
  placed repeatedly. Changing a placed annotation still works
  and updates the preset.

### 日本語

- 注釈の移動・拡縮中も、形状を間引いて（80ms）ホストへ送る
  ようにした。従来は離したときだけ送っていたため、ホストの
  スクリーンショットがドラッグ開始位置で注釈を差し引き、
  その跡が名前ラベルの残像として見えていた（300%拡大で顕著）。
  ドラッグ中は自分のエコーの形状を適用しないので、ポインターの
  動きの間で注釈が戻ることもない。
- 記号・線ツール: 分割ボタンの▾メニューで配置前にプリセット
  （記号11種類、線種と矢印）を選べ、ボタンに現在の選択が
  見える。配置しても選択ツールへ切り替わらないので、同じ
  記号・線を連続して配置できる。配置後の切替も従来どおりで、
  プリセットにも反映される。

## [0.6.9] - 2026-12-26

### English

- Invite panel: pressing Copy now shows "copied" on the button
  itself and the panel closes itself shortly after; on failure it
  stays open with a clear message as the Ctrl+C fallback. Other
  copy buttons share the same feedback timing.
- Annotation options: only the selected annotation's own controls
  show (line style/arrow for a line, symbol switch for a symbol).
  Showing both overflowed under the zoom controls, so line options
  could not be reached.
- Participant layout: the shared screen now takes all remaining
  height (100dvh flex column) and 100% fits the whole image into
  it, so there is no dead black band under the image and no page
  scrollbar when it fits. Zooming past fit scrolls inside the
  stage area as before.
- Symbols: eleven kinds now (star, triangle, pin, check, cross,
  question, exclaim, heart, circle, square, arrow), picked from a
  palette after placement, so meaning reads from shape alone
  without relying on colour. Glyphs are drawn from shared paths
  on canvas, in the record HTML/PDF/Markdown, and on the buttons;
  no icon font is bundled.

### 日本語

- 招待パネル: 「コピー」を押すとボタン自体が「コピーしました」
  になり、短時間後にパネルが自動で閉じる。失敗時は閉じずに
  分かる表示のまま、Ctrl+Cの予備として残る。他のコピー
  ボタンも同じフィードバックのタイミングに揃えた。
- 注釈オプション: 選択中の注釈の設定だけを表示する（線なら
  線種・矢印、記号なら記号の切替）。両方を出すと拡大/縮小の
  裏に隠れて線の選択肢に触れなかった。
- 参加者レイアウト: 共有画面が残りの高さを全部使う形にし
  （100dvhのflex構成）、100%で画像全体が収まるようにした。
  画像の下の黒い余白と、収まっているときのページの
  スクロールバーが無くなる。拡大時のスクロールは従来どおり
  共有画面の領域内だけ。
- 記号: 星・三角・ピン・チェック・バツ・疑問符・感嘆符・
  ハート・丸印・四角印・矢印の11種類に増え、配置後に
  パレットから切り替えられる。色に頼らず形で意味が分かる。
  字形はパス描画で、画面・記録HTML／PDF／Markdown・
  ボタンで同じパスを共有する（アイコンフォントは同梱しない）。

## [0.6.8] - 2026-12-26

### English

- Pointer trail: the host overlay aged points by the sender's
  clock, so delay and clock skew ate the fade and the trail was
  gone almost as soon as it appeared on the host screen. Every
  screen now shares one fade duration (1.8s) and ages received
  points from arrival time, preserving in-batch spacing.
- Symbols: star/triangle merged into one "place symbol" button;
  the symbol can be switched after placement, and resizing keeps
  it square instead of stretching width and height independently.
- Lines: new line annotation with solid/dashed/dotted styles and
  no/one/both arrowheads, switchable after placement; endpoints
  can be dragged to change direction and length.
- Rect/ellipse/marker/line now require a minimum 12px drag, so a
  stray click no longer leaves an annotation behind. Symbol and
  sticky keep click placement.

### 日本語

- ポインター残像: ホスト側だけ送信者の時計でフェードを数えて
  いたため、遅延や時計のずれで残像が一瞬で消えていた。全画面
  で共通のフェード時間（1.8秒）にし、受け取った側は到着時刻
  起点で数えるようにした。
- 記号: 星／三角を「記号を配置」ボタンに統合。配置後に
  ☆／△を切り替えられ、大きさ変更は縦横比を保つ。
- 線: 実線／破線／点線と矢印なし／片方／両方を配置後に
  切り替えられる線注釈を追加。両端ドラッグで向きと長さを
  変えられる。
- 四角・丸・マーカー・線は最小12pxのドラッグが無いと
  配置されないようにし、誤クリックで描かれないようにした。
  記号と付箋はクリック配置のまま。

## [0.6.7] - 2026-12-26

### English

- Participant display area: the connection status moved into the
  top toolbar next to the sharing status, and the connect panel
  disappears entirely while connected instead of leaving a summary
  row. The usage help is now a floating button over the shared
  screen; the text appears only when pressed and closes with the
  ✕, the button, or Escape, so it no longer takes layout height.

### 日本語

- 参加者側の表示領域を広げた。接続状態を一番上のツールバー
  （共有中の表示の傍）へ移し、接続中は接続パネル自体を表示
  しない。使い方は共有画面の上に浮かぶボタンにし、押した
  ときだけフローティングで表示、✕・ボタン・Escapeで閉じる。
  どちらもレイアウトの高さを取らなくなった。

## [0.6.6] - 2026-12-26

### English

- Fixed join failures seen on a real device: a second tab in the
  same browser profile joining while the first was connected was
  silently dropped by the host and eventually blamed code expiry;
  it is now rejected explicitly with guidance to use another
  browser/profile. Join replies are encrypted under the code the
  request decrypted under, host presence is sent under the current
  code only (no more phantom decrypt failures), and concurrent
  open/reissue no longer creates a second meeting or leaves a
  replaced code on screen.
- Offer creation failing because the browser produced no ICE
  candidates is no longer reported as a wrong join code; the
  participant page says the reception was confirmed and points at
  the browser/network instead. The name gate no longer waits
  forever when the host could not reserve a color.

### 日本語

- 実機で起きた参加失敗を直した。同じブラウザプロファイルの
  別タブが、参加中のタブと同時に申し込むと、ホストが無言で
  捨てて最終的にコード期限切れの表示になっていた。明示的に
  拒否し、別のブラウザ／プロファイルから参加するよう案内する。
  参加申し込みへの返信は申し込みが復号できたコードで暗号化し、
  ホスト生存信号は現在のコードだけで送る（復号失敗の誤計上を
  解消）。受付を開く／再発行の二重実行で会議が複数作られたり、
  置き換わったコードが画面に残ったりしないようにした。
- ブラウザが直接接続の候補を取得できずoffer作成に失敗した
  場合を、参加コード違いと表示しないようにした。受付確認は
  済んでいることを示し、ブラウザ／ネットワーク側を案内する。
  ホストが色を予約できなかった場合に名前ゲートが固まらない
  ようにした。

## [0.6.5] - 2026-12-26

### English

- The hand-off (manual code exchange) path is now insurance that
  stays off the normal screen: the participant panel and the host
  section start hidden and appear only when the normal route fails
  (endpoint unreachable, authentication failure, or acceptance
  failure). The participant-page file download likewise stays
  inside the collapsed guide; the public URL is canonical.
- Documented the premise that the auth endpoint (workers.dev) is
  reachable and joining needs no cumbersome exchange; if that
  premise fails, stopping development/distribution is to be
  considered instead of promoting the hand-off path. Inventory in
  `docs/simplification-inventory.md`.

### 日本語

- 接続コード手渡し方式を、通常画面に出ない保険にした。
  参加者側パネルとホスト側の節は初期非表示で、通常経路が
  失敗したとき（エンドポイント不達・認証失敗・受付失敗）に
  だけ案内として現れる。参加者ページファイルのダウンロードも
  折りたたんだ手順の中だけに置き、公開URLを正とした。
- 認証エンドポイント（workers.dev）へアクセスでき、会議開始時に
  煩雑なやり取りが不要であることを前提とする決定を文書化した。
  前提が崩れる場合は手渡しを本命化せず、開発／配布の停止を
  検討する。棚卸しは `docs/simplification-inventory.md`。

## [0.6.4] - 2026-12-26

### English

- Fixed the participant-side "host is not displaying a shared tab"
  notice and follow button while the host operates another window
  (reception page, or a participant window in the same Chrome).
  A shared page now counts as presented while it is the active tab
  of a non-minimized window; window focus is no longer required,
  so capture no longer pauses in that situation. The judgement and
  the follow-button state table moved to `host-display.js` with
  unit tests.
- Removed a duplicated "stop sharing all tabs" button on the host
  page (one enabled and one disabled copy were always shown).
- Fixed window rows in "1. Start sharing" overflowing the section
  with long tab titles; they now ellipsize inside the frame and
  show the full title on hover.
- Added `docs/real-device-checks.md`, classifying every remaining
  real-device check into covered-by-tests vs. needs-the-real-device.

### 日本語

- ホストが別ウィンドウ（受付ページや、同じChromeの参加者
  ウィンドウ）を操作している間、参加者側に「ホストは共有タブを
  表示していません」が出て追従ボタンが無効になり、撮影も止まる
  問題を直した。共有ページは、最小化されていないウィンドウの
  前面タブである間は表示中として扱い、ウィンドウのフォーカスは
  問わない。判定と追従ボタンの状態表は `host-display.js` へ
  移し、単体テストで固定した。
- ホスト画面で「全タブの共有を停止」が常に2つ（有効と無効）
  表示されていた重複を除いた。
- 「1. 共有開始」のウィンドウ行が長いタイトルで枠からはみ出す
  問題を直した。枠内で省略表示し、ホバーで全文が見える。
- 実機確認項目を「テストで実施済み」と「本人でないとできない」
  に仕分けた `docs/real-device-checks.md` を追加した。

## [0.6.3] - 2026-12-26

### English

- Switched the public Pusher app key in `ghost-band-config.js` to
  the new credential set created when rotating the old secret.
  The host extension and participant page now connect with the new
  key, matching the secret registered on the auth endpoint. The
  endpoint's `PUSHER_KEY` must be updated to the same key.

### 日本語

- 公開設定 `ghost-band-config.js` のPusher app keyを、旧secret
  再発行時に作成した新しい認証情報セットのkeyへ差し替えた。
  ホスト拡張と参加者ページは新keyで接続し、認証エンドポイントへ
  登録済みの新secretと対になる。エンドポイント側の
  `PUSHER_KEY` も同じkeyへ更新する必要がある。

## [0.6.2] - 2026-12-26

### English

- Fixed blurry participant images when the host shared a fullscreen
  (or otherwise large) window. Screenshots for network participants
  were always shrunk to at most 1600px wide, below the device
  pixels participants paint them across, so text was upscaled. The
  transport width now follows the captured CSS width (×1.25,
  bounded to 1600–2560px), and frames at or under the cap are sent
  as captured without an extra JPEG re-encode.

### 日本語

- ホストが全画面（または大きなウィンドウ）を共有したとき、
  参加者側の画像がぼやける問題を直した。ネットワーク参加者向け
  静止画は常に幅1600px以下へ縮小されており、参加者側の表示
  デバイスピクセル数より小さく引き伸ばされていた。送信幅は
  撮影範囲のCSS幅×1.25（1600〜2560pxの範囲）に追随し、
  上限以下なら撮影したまま送って再圧縮しない。

## [0.6.1] - 2026-12-26

### English

- Moved the participant page to this repository's GitHub Pages
  (<https://masanori-satake.github.io/Ghost-Band/>). A new
  `deploy-pages` workflow builds the single-file participant page
  and publishes it; invite links and the participant page URL in
  public settings now point to the new URL. The old URL
  (meeting-pointer/) becomes a notice redirecting to the new one.

### 日本語

- 参加者ページをこのリポジトリのGitHub Pages
  （<https://masanori-satake.github.io/Ghost-Band/>）へ移行した。
  新規ワークフロー `deploy-pages` が単一HTMLを生成して公開し、
  招待リンクと公開設定の参加者ページURLは新URLを指す。
  旧URL（meeting-pointer/）は新URLへの案内へ置き換える。

## [0.6.0] - 2026-12-25

### English

- Switched the host extension and participant page to the auth
  endpoint: the Pusher secret no longer exists in any client.
  Clients carry only public settings (`ghost-band-config.js`: app
  key, cluster, auth endpoint URL); `pusher-config.js` and its
  example are gone, so a fresh clone loads and works with no secret
  setup. Meeting registration, code reissue/close, join
  verification, and Pusher channel signing go through the endpoint
  API. Invite links are now `?meeting=<meetingId>&code=<6 digits>`
  (both removed from the URL after connecting); code-only entry
  still works. Signaling encryption is bound to
  `meetingId + ':' + code`, and after a reissue the host still
  decrypts signals from participants who joined with the old code.
  Join failures do not reveal the reason; when the endpoint is
  unreachable the page guides participants to the manual
  connection-code exchange. The participant standalone page no
  longer embeds any secret and can be published as-is.

### 日本語

- ホスト拡張と参加者ページを認証エンドポイント方式へ切り替え、
  Pusher secretを全クライアントから除去した。クライアントが持つ
  のは公開設定（`ghost-band-config.js`: app key・cluster・認証
  サーバーURL）だけで、`pusher-config.js` と見本は廃止。clone
  したままsecret設定なしで使える。会議登録・コード再発行・
  受付終了・参加コード検証・Pusherチャネル認証はエンドポイント
  API経由になった。招待リンクは
  `?meeting=<meetingId>&code=<6桁>` 形式（接続成功後に両方を
  URLから除去）で、コードだけの手入力も従来どおり使える。
  シグナリング暗号化は `meetingId + ':' + code` に束縛し、
  再発行後も旧コードで参加した参加者の信号を復号できる。
  参加失敗は理由を区別しない表示にし、エンドポイントに届かない
  場合は手渡し方式へ誘導する。参加者ページ単一HTMLにもsecretは
  入らなくなり、そのまま公開できる形になった。

### English

- Added the authentication endpoint (`auth-worker/`, Cloudflare
  Workers + Durable Objects) that will hold the Pusher secret
  server-side: meeting registration, join-code verification with
  brute-force lockout, Pusher channel auth signing, reissue and
  close. Design notes moved to `docs/auth-endpoint-design.md`.
  The extension and participant page were unchanged in that step.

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
