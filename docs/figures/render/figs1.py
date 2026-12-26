import sys; sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from draw import Fig

# 01 architecture
f = Fig("図1 全体構成 — 正本はホスト拡張の背景（background.js）", 16, 9.5)
f.group(1, 6, 62, 47, "ホストのPC（Chrome拡張 Ghost-Band）")
f.box("tab", 3, 38, 27, 11, "共有タブ（元のページ）", "content.js を注入\n注釈レイヤー＋共有中表示", "host")
f.box("bg", 36, 38, 25, 11, "背景 background.js", "正本: 共有ページ一覧・注釈\n参加者名簿・色の割当\n撮影と差し引き・状態放送", "core")
f.box("launcher", 3, 25, 27, 10, "フローティングボタン", "launcher.js（全http/httpsページ）\n未共有のときだけ表示", "host")
f.box("hostpage", 36, 25, 25, 10, "受付画面 host.html", "参加受付（Pusher／手渡し）\nWebRTC接続を保持し中継\n保存・書き出しの入口", "host")
f.box("popup", 3, 9, 27, 12, "ポップアップ popup.html", "共有開始／停止\n注釈表示・名前入力方式\n受付画面を開く", "host")
f.box("store", 36, 9, 25, 12, "保存場所", "設定: chrome.storage.local\n会議の控え: storage.session", "plain")
f.group(66, 20, 33, 33, "参加者（拡張なし）")
f.box("part", 69, 38, 27, 11, "参加者ページ participant.js", "公開URL／単一HTML\n静止画＋注釈を描き直す", "part")
f.box("local", 69, 24, 27, 10, "同じChromeの参加者ページ", "拡張内ポートで直接接続\n（試し用・同じPC）", "part")
f.box("pusher", 69, 8, 27, 10, "Pusher（外部サービス）", "出会い専用。暗号化した\n接続情報だけが通る", "ext")
f.arrow("tab", "bg", "ポート接続", "r", "l")
f.arrow("hostpage", "bg", "中継ポート", "t", "b", both=True, lx=7, ly=0)
f.arrow("launcher", "bg", "", "tr", "bl", rad=0.15)
f.arrow("popup", "hostpage", "", "tr", "bl", rad=0.1)
f.arrow("part", "hostpage", "WebRTCデータチャネル\n（直接通信・同一LAN）", "bl", "tr", rad=0.25, ly=2)
f.arrow("local", "bg", "拡張内ポート", "l", "br", rad=-0.1)
f.arrow("pusher", "hostpage", "参加申し込み・\n接続情報の交換", "tl", "br", rad=0.2, ly=-1)
f.arrow("part", "pusher", "", "b", "t", lx=9)
f.note(1.5, 4.2, "画面の静止画と注釈はPusherを通らない。参加者↔ホストはWebRTCで直接やり取りし、受付画面が背景へ中継する。")
f.save("01-architecture.png")

# 02 start sharing
f = Fig("図2 画面共有の開始 — 入口は5つ、行き先は同じ addSharedTab", 16, 9.5)
f.box("btn", 2, 44, 30, 9, "フローティングボタン「Ghost-Band」", "ページ右端。未共有のときだけ", "host")
f.box("key", 2, 34, 30, 9, "Alt+Shift+M", "表示中のタブの共有開始／停止", "host")
f.box("ctx", 2, 24, 30, 9, "右クリックメニュー", "「Ghost-Band: このタブの共有開始／停止」", "host")
f.box("pop", 2, 14, 30, 9, "ポップアップ", "「このタブの共有開始／共有に追加」", "host")
f.box("list", 2, 4, 30, 9, "受付画面「共有を開始するタブ」", "開いているタブ一覧（PWA含む）から選ぶ", "host")
f.box("toggle", 40, 34, 26, 12, "toggleSharingForTab", "共有中のページなら停止\n未共有ページなら明示追加\nhttp/https以外は拒否", "core")
f.box("add", 40, 18, 26, 12, "addSharedTab（背景）", "前会議の残りがあれば\nクリーン開始で消す\nページを「明示共有」で登録", "core")
f.box("inject", 73, 36, 25, 11, "注釈レイヤーを注入", "content.js＋shapes.js\n共有中表示・見ている人", "host")
f.box("loop", 73, 22, 25, 11, "撮影ループ開始", "約0.7秒間隔\n表示中の共有ページだけ撮影", "host")
f.box("state", 73, 8, 25, 11, "状態を全員へ放送", "共有ページ一覧・名簿\n参加者のタブ列に現れる", "part")
for a in ["btn","key","ctx"]:
    f.arrow(a, "toggle", "", "r", "l", rad=0.08)
f.arrow("pop", "add", "", "r", "l")
f.arrow("list", "add", "", "r", "l", rad=-0.05)
f.arrow("toggle", "add", "開始の場合", "b", "t")
f.arrow("add", "inject", "", "r", "l", rad=0.15)
f.arrow("add", "loop", "", "r", "l")
f.arrow("add", "state", "", "r", "l", rad=-0.15)
f.note(40, 15.5, "※ 同じタブの中で別ページへ移動しても自動では共有されない。\n　 移動先も見せたいときは、そのページで明示的に共有操作する。", fs=9.5)
f.save("02-start-sharing.png")

# 03 pusher join sequence (lanes)
f = Fig("図3 参加の流れ（Pusher方式）— コードが資格、承認操作はない", 16, 13)
# lane headers
for x, t, k in [(2,"ホスト（受付画面）","host"), (36,"Pusher","ext"), (68,"参加者ページ","part")]:
    f.box("lane"+t[:2], x, 70, 30, 6, t, "", k)
steps = [
 ("1.「受付を開く」→ 6桁コード発行（有効10分）\n招待リンク／招待文をコピーして送る", 2, 30),
 ("2. 招待リンクを開く（?code=6桁で自動申し込み）\nまたはコードを手入力", 68, 30),
 ("3. join-request（暗号化）", 36, 30),
 ("4. 色を予約して join-accepted\n（名前入力方式＋色・自動名を同送）", 2, 30),
 ("5. 名前確認画面で名前を確定\n※この時点ではホスト画面は見えない", 68, 30),
 ("6. 参加者が接続情報 offer を作って送る（暗号化）", 68, 30),
 ("7. ホストが answer を作って返す（暗号化）", 2, 30),
 ("8. WebRTC直接接続が成立（同一LAN）\nURLの ?code= は履歴置換で消える", 36, 30),
 ("9. hello（名前・色・所有者ID）→ 色を確定\n→ 全注釈＋各ページ最後の静止画を同期", 36, 30),
]
y = 67.5
for i, (t, x, w) in enumerate(steps):
    kind = "core" if i in (7, 8) else ("ext" if x == 36 else ("host" if x == 2 else "part"))
    f.box(f"s{i}", x, y-5.6, w, 6.2, t.split("\n")[0], "\n".join(t.split("\n")[1:]), kind, fs=9)
    if i: f.arrow(f"s{i-1}", f"s{i}", "", "b", "t", rad=0.12 if x != steps[i-1][1] else 0)
    y -= 6.9
f.note(2, 3.4, "暗号化: 6桁コードから鍵を作る（PBKDF2→AES-GCM）。チャンネル名もコードのハッシュで、コード自体は出ない。\n接続情報の交換が済めばPusherの役目は終わり。以後の画面・注釈はWebRTC直接通信。試行は1コードあたり10件まで。", fs=9.5)
f.save("03-join-pusher.png")

# 04 manual
f = Fig("図4 参加の流れ（接続コード手渡し方式・予備）", 16, 8.5)
f.box("p1", 2, 34, 30, 12, "参加者: 招待コードを作る", "参加者ページで名前を確認し\n接続情報 offer を\n「MP1.」で始まる文字列にする", "part")
f.box("chat", 37, 34, 26, 12, "手で渡す", "Teamsチャット等に貼って送る\n（外部サービス不要）", "plain")
f.box("h1", 68, 34, 30, 12, "ホスト: 貼って受け付ける", "受付画面の予備欄に貼る\n＝この受け付けが承認に当たる\n返信コード answer ができる", "host")
f.box("h2", 68, 16, 30, 12, "ホスト: 返信コードを送り返す", "コピーして参加者へ", "host")
f.box("p2", 2, 16, 30, 12, "参加者: 返信コードを貼る", "WebRTC直接接続が成立\n以後はPusher方式と同じ", "part")
f.arrow("p1", "chat", "招待コード", "r", "l")
f.arrow("chat", "h1", "", "r", "l")
f.arrow("h1", "h2", "", "b", "t")
f.arrow("h2", "p2", "返信コード", "l", "r", rad=0.1)
f.note(2, 12, "Pusherへ接続できない環境向けの予備。名前入力方式はこの経路では「デフォルト名入り」になる。\n接続コードは接続情報（SDP全文）を圧縮・符号化したもの。STUN/TURNは使わないため、同一LAN内でのみつながる。")
f.save("04-join-manual.png")
